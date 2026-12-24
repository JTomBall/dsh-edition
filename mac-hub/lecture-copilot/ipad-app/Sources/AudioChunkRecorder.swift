import AVFoundation
import Foundation
import UIKit

struct PendingAudioChunk: Identifiable {
    let id = UUID()
    let sessionId: String
    let chunkIndex: Int
    let elapsedSec: Int
    let fileURL: URL
}

/// True background iPadOS lecture recorder:
/// - Keeps AVAudioSession active while switching to GoodNotes / locking screen
/// - Rotates compact AAC .m4a chunks every 40 seconds
/// - Queues chunks on disk & retries automatically if classroom Wi-Fi drops briefly
@MainActor
final class AudioChunkRecorder: NSObject, ObservableObject {
    @Published var isRecording = false
    @Published var elapsedSeconds = 0
    @Published var uploadedCount = 0
    @Published var pendingCount = 0
    @Published var lastUploadError = ""

    private let chunkDurationSec = 40
    private var recorder: AVAudioRecorder?
    private var currentSessionId = ""
    private var currentChunkIndex = 0
    private var currentChunkURL: URL?
    private var recordingStartDate: Date?
    private var rotateTimer: Timer?
    private var tickTimer: Timer?
    private var pendingQueue: [PendingAudioChunk] = []
    private var isUploading = false
    private var apiProvider: (() -> LectureAPI)?
    private var onChunkUploaded: (() -> Void)?

    private var chunksRootDir: URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("LecturePendingChunks", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    override init() {
        super.init()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )
    }

    func start(
        sessionId: String,
        apiProvider: @escaping () -> LectureAPI,
        onChunkUploaded: @escaping () -> Void
    ) throws {
        self.currentSessionId = sessionId
        self.apiProvider = apiProvider
        self.onChunkUploaded = onChunkUploaded
        self.currentChunkIndex = 0
        self.uploadedCount = 0
        self.elapsedSeconds = 0
        self.lastUploadError = ""

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
            .playAndRecord,
            mode: .default,
            options: [.mixWithOthers, .defaultToSpeaker, .allowBluetooth]
        )
        try session.setActive(true)

        recordingStartDate = Date()
        isRecording = true
        try startNextChunkRecorder()

        tickTimer?.invalidate()
        tickTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, let start = self.recordingStartDate, self.isRecording else { return }
                self.elapsedSeconds = Int(Date().timeIntervalSince(start))
            }
        }
        RunLoop.main.add(tickTimer!, forMode: .common)

        rotateTimer?.invalidate()
        rotateTimer = Timer.scheduledTimer(withTimeInterval: TimeInterval(chunkDurationSec), repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.rotateChunk()
            }
        }
        RunLoop.main.add(rotateTimer!, forMode: .common)
    }

    func stopAndFlush() async {
        guard isRecording else { return }
        isRecording = false
        rotateTimer?.invalidate()
        rotateTimer = nil
        tickTimer?.invalidate()
        tickTimer = nil

        finalizeCurrentChunk()

        // Wait up to 20s for remaining queued chunks to finish uploading before ending session
        for _ in 0..<40 {
            if pendingQueue.isEmpty && !isUploading { break }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }

        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func startNextChunkRecorder() throws {
        currentChunkIndex += 1
        let fileURL = chunksRootDir.appendingPathComponent("\(currentSessionId)_chunk_\(currentChunkIndex).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 24000,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 48000,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue
        ]
        let rec = try AVAudioRecorder(url: fileURL, settings: settings)
        rec.prepareToRecord()
        rec.record()
        recorder = rec
        currentChunkURL = fileURL
    }

    private func rotateChunk() {
        guard isRecording else { return }
        finalizeCurrentChunk()
        do {
            try startNextChunkRecorder()
        } catch {
            lastUploadError = "续录失败: \(error.localizedDescription)"
        }
    }

    private func finalizeCurrentChunk() {
        guard let rec = recorder, let url = currentChunkURL else { return }
        rec.stop()
        recorder = nil
        currentChunkURL = nil

        let idx = currentChunkIndex
        let elapsed = elapsedSeconds
        let sid = currentSessionId
        if FileManager.default.fileExists(atPath: url.path) {
            pendingQueue.append(PendingAudioChunk(sessionId: sid, chunkIndex: idx, elapsedSec: elapsed, fileURL: url))
            pendingCount = pendingQueue.count
            pumpUploadQueue()
        }
    }

    private func pumpUploadQueue() {
        guard !isUploading, !pendingQueue.isEmpty, let api = apiProvider?() else { return }
        isUploading = true
        let next = pendingQueue[0]

        Task {
            do {
                try await api.uploadChunk(
                    sessionId: next.sessionId,
                    chunkIndex: next.chunkIndex,
                    elapsedSec: next.elapsedSec,
                    fileURL: next.fileURL
                )
                try? FileManager.default.removeItem(at: next.fileURL)
                await MainActor.run {
                    if !self.pendingQueue.isEmpty && self.pendingQueue[0].id == next.id {
                        self.pendingQueue.removeFirst()
                    }
                    self.uploadedCount += 1
                    self.pendingCount = self.pendingQueue.count
                    self.lastUploadError = ""
                    self.isUploading = false
                    self.onChunkUploaded?()
                    self.pumpUploadQueue()
                }
            } catch {
                await MainActor.run {
                    self.lastUploadError = "切片#\(next.chunkIndex)待重传: \(error.localizedDescription)"
                    self.isUploading = false
                }
                // Automatic backoff retry for brief classroom Wi-Fi drops
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                await MainActor.run {
                    self.pumpUploadQueue()
                }
            }
        }
    }

    @objc private func handleAudioInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let typeVal = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeVal) else { return }
        if type == .ended && isRecording {
            try? AVAudioSession.sharedInstance().setActive(true)
            recorder?.record()
        }
    }
}
