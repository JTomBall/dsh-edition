import SwiftUI
import UniformTypeIdentifiers
import UIKit

struct ContentView: View {
    @AppStorage("lecture_server_url") private var serverURL = "http://100.x.y.z:18795"
    @AppStorage("lecture_api_token") private var apiToken = ""

    @StateObject private var recorder = AudioChunkRecorder()
    @State private var books: [TextbookSummary] = []
    @State private var selectedBookId = ""
    @State private var activeSession: LectureSession?
    @State private var asrBadge = "未连接"
    @State private var isConnected = false
    @State private var statusBanner = ""
    @State private var showSettings = false
    @State private var showPDFImporter = false
    @State private var showCamera = false
    @State private var isBusy = false
    @State private var pollTimer: Timer?

    private var api: LectureAPI {
        LectureAPI(baseURL: serverURL, apiToken: apiToken)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                headerCard
                actionControls
                if !statusBanner.isEmpty {
                    Text(statusBanner)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 4)
                }
                liveTimeline
            }
            .padding()
            .navigationTitle("大肥鱼课堂")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(isConnected ? Color.green : Color.orange)
                            .frame(width: 9, height: 9)
                        Text(asrBadge)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    HStack(spacing: 12) {
                        Button {
                            showPDFImporter = true
                        } label: {
                            Label("传课本", systemImage: "doc.badge.plus")
                        }
                        Button {
                            showSettings = true
                        } label: {
                            Image(systemName: "gearshape")
                        }
                    }
                }
            }
            .sheet(isPresented: $showSettings) {
                settingsSheet
            }
            .sheet(isPresented: $showCamera) {
                CameraCaptureView { image in
                    uploadBoardImage(image)
                }
            }
            .fileImporter(
                isPresented: $showPDFImporter,
                allowedContentTypes: [.pdf],
                allowsMultipleSelection: false
            ) { result in
                handlePDFSelection(result)
            }
            .task {
                await refreshServerAndBooks()
            }
        }
    }

    private var headerCard: some View {
        VStack(spacing: 10) {
            HStack {
                Picker("选择课本", selection: $selectedBookId) {
                    Text("不绑定课本").tag("")
                    ForEach(books) { book in
                        Text("\(book.title) (\(book.pageCount)页)").tag(book.id)
                    }
                }
                .pickerStyle(.menu)
                .disabled(recorder.isRecording)

                Spacer()

                if let page = activeSession?.currentPage, page > 0 {
                    Text("当前 P.\(page)")
                        .font(.caption.bold())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color.blue.opacity(0.18))
                        .foregroundStyle(.blue)
                        .clipShape(Capsule())
                }
            }

            if recorder.isRecording {
                HStack {
                    Label("后台录音中 \(formatTime(recorder.elapsedSeconds))", systemImage: "waveform.circle.fill")
                        .font(.subheadline.bold())
                        .foregroundStyle(.red)
                    Spacer()
                    Text("已传 \(recorder.uploadedCount) 段 · 队列 \(recorder.pendingCount)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text("现在可直接切去 GoodNotes 记笔记或锁屏，每 40 秒自动同步至 Mac mini。")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !recorder.lastUploadError.isEmpty {
                Text(recorder.lastUploadError)
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(12)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }

    private var actionControls: some View {
        HStack(spacing: 10) {
            if !recorder.isRecording {
                Button {
                    startClass()
                } label: {
                    Label("开始上课（支持真后台）", systemImage: "record.circle")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(.blue)
                .disabled(isBusy)
            } else {
                Button {
                    triggerConfused()
                } label: {
                    Label("没听懂", systemImage: "questionmark.circle.fill")
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
                .disabled(isBusy)

                Button {
                    showCamera = true
                } label: {
                    Label("拍黑板", systemImage: "camera.fill")
                        .padding(.vertical, 6)
                }
                .buttonStyle(.bordered)
                .disabled(isBusy)

                Button {
                    finishClass()
                } label: {
                    Label("下课", systemImage: "stop.circle.fill")
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                .disabled(isBusy)
            }
        }
    }

    private var liveTimeline: some View {
        ScrollView {
            LazyVStack(spacing: 10) {
                if let session = activeSession {
                    let confusedList = (session.confused ?? []).reversed()
                    ForEach(Array(confusedList)) { c in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text("❓ 急救拆解\(c.page != nil ? " · P.\(c.page!)" : "")")
                                    .font(.caption.bold())
                                    .foregroundStyle(.purple)
                                Spacer()
                                Text(formatTime(Int(c.elapsedSec)))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Text(c.explanation)
                                .font(.subheadline)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.purple.opacity(0.10))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }

                    let boardList = (session.boards ?? []).reversed()
                    ForEach(Array(boardList)) { b in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text("📷 板书解析\(b.page != nil ? " · P.\(b.page!)" : "")")
                                    .font(.caption.bold())
                                    .foregroundStyle(.green)
                                Spacer()
                                Text(formatTime(Int(b.elapsedSec)))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Text(b.summary)
                                .font(.subheadline)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.green.opacity(0.10))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }

                    let entries = (session.entries ?? []).filter { $0.status != "chitchat" }.reversed()
                    ForEach(Array(entries)) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                if let p = entry.page {
                                    Text("P.\(p)")
                                        .font(.caption.bold())
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 2)
                                        .background(Color.blue.opacity(0.18))
                                        .foregroundStyle(.blue)
                                        .clipShape(Capsule())
                                }
                                Text(entry.section ?? "课堂要点")
                                    .font(.subheadline.bold())
                                Spacer()
                                Text(formatTime(Int(entry.elapsedSec)))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            if let ref = entry.textbookRef, !ref.isEmpty {
                                Text("📖 \(ref)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            ForEach(entry.teacherExtras ?? [], id: \.self) { extra in
                                Text("• \(extra)")
                                    .font(.subheadline)
                            }
                            ForEach(entry.examAlerts ?? [], id: \.self) { alert in
                                Text("⭐ 考点/作业：\(alert)")
                                    .font(.caption.bold())
                                    .padding(6)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(Color.red.opacity(0.12))
                                    .foregroundStyle(.red)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                            }
                            if let vocab = entry.vocab, !vocab.isEmpty {
                                Text(vocab.map { "\($0.jp)(\($0.reading ?? ""))=\($0.zh ?? "")" }.joined(separator: " ｜ "))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                } else {
                    VStack(spacing: 8) {
                        Image(systemName: "book.closed.circle")
                            .font(.system(size: 38))
                            .foregroundStyle(.secondary)
                        Text("先点右上角「传课本」导入 PDF，再点「开始上课」")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Text("支持 iPad 分屏 / 侧拉 Slide Over / 切去 GoodNotes 真后台录")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.top, 48)
                }
            }
        }
    }

    private var settingsSheet: some View {
        NavigationStack {
            Form {
                Section("Mac mini 课堂服务连接") {
                    TextField("服务器地址 (如 http://100.x.y.z:18795)", text: $serverURL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("API Token (hub-config.json 中的 apiToken)", text: $apiToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section {
                    Button("保存并测试连接") {
                        showSettings = false
                        Task { await refreshServerAndBooks() }
                    }
                }
            }
            .navigationTitle("连接设置")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("关闭") { showSettings = false }
                }
            }
        }
    }

    private func formatTime(_ sec: Int) -> String {
        String(format: "%02d:%02d", sec / 60, sec % 60)
    }

    private func refreshServerAndBooks() async {
        do {
            let h = try await api.health()
            isConnected = h.ok
            if h.asr?.ready == true {
                asrBadge = "M4 MLX 就绪"
            } else {
                asrBadge = "已连接(ASR预热)"
            }
            if !apiToken.isEmpty {
                books = try await api.fetchBooks()
                if selectedBookId.isEmpty, let first = books.first {
                    selectedBookId = first.id
                }
            }
        } catch {
            isConnected = false
            asrBadge = "未连接"
            statusBanner = "请点右上角齿轮填入 Mac mini Tailscale IP 与 apiToken"
        }
    }

    private func startClass() {
        isBusy = true
        statusBanner = "正在初始化课堂会话…"
        Task {
            do {
                let selectedBook = books.first { $0.id == selectedBookId }
                let session = try await api.startSession(bookId: selectedBook?.id, title: selectedBook?.title)
                activeSession = session
                try recorder.start(
                    sessionId: session.id,
                    apiProvider: { api },
                    onChunkUploaded: {
                        Task { await refreshActiveSession() }
                    }
                )
                startPolling()
                statusBanner = "🎙 已开始后台录音！现在可以放心切去 GoodNotes 记笔记。"
            } catch {
                statusBanner = "启动失败：\(error.localizedDescription)"
            }
            isBusy = false
        }
    }

    private func triggerConfused() {
        guard let sid = activeSession?.id else { return }
        isBusy = true
        statusBanner = "正在结合课本拆解刚才 90 秒老师讲的内容…"
        Task {
            do {
                _ = try await api.triggerConfused(sessionId: sid, elapsedSec: recorder.elapsedSeconds)
                await refreshActiveSession()
                statusBanner = "✅ 急救拆解已置顶！"
            } catch {
                statusBanner = "拆解失败：\(error.localizedDescription)"
            }
            isBusy = false
        }
    }

    private func uploadBoardImage(_ image: UIImage) {
        guard let sid = activeSession?.id,
              let jpeg = image.jpegData(compressionQuality: 0.72) else { return }
        isBusy = true
        statusBanner = "正在识别黑板内容并锚定页码…"
        Task {
            do {
                _ = try await api.uploadBlackboard(sessionId: sid, elapsedSec: recorder.elapsedSeconds, jpegData: jpeg)
                await refreshActiveSession()
                statusBanner = "📷 板书已识别并加入时间轴！"
            } catch {
                statusBanner = "板书上传失败：\(error.localizedDescription)"
            }
            isBusy = false
        }
    }

    private func finishClass() {
        guard let sid = activeSession?.id else { return }
        isBusy = true
        statusBanner = "正在补传最后一段音频并生成完整精讲笔记…"
        stopPolling()
        Task {
            await recorder.stopAndFlush()
            do {
                let res = try await api.finishSession(sessionId: sid)
                await refreshActiveSession()
                statusBanner = "🎉 已完成！笔记已自动发至 Telegram & Google Drive（\(res.finalNotes?.pageRange ?? "")）"
            } catch {
                statusBanner = "总结失败：\(error.localizedDescription)"
            }
            isBusy = false
        }
    }

    private func handlePDFSelection(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, let url = urls.first else { return }
        isBusy = true
        statusBanner = "正在上传 PDF 课本到 Mac mini 建索引…"
        Task {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            do {
                let data = try Data(contentsOf: url)
                let fileName = url.lastPathComponent
                let title = url.deletingPathExtension().lastPathComponent
                try await api.uploadTextbook(pdfData: data, fileName: fileName, title: title)
                await refreshServerAndBooks()
                statusBanner = "📚 课本《\(title)》已上传并完成页码与日语术语索引！"
            } catch {
                statusBanner = "课本上传失败：\(error.localizedDescription)"
            }
            isBusy = false
        }
    }

    private func startPolling() {
        stopPolling()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 10.0, repeats: true) { _ in
            Task { await refreshActiveSession() }
        }
    }

    private func stopPolling() {
        pollTimer?.invalidate()
        pollTimer = nil
    }

    private func refreshActiveSession() async {
        guard let sid = activeSession?.id else { return }
        if let updated = try? await api.fetchSession(id: sid) {
            activeSession = updated
        }
    }
}

struct CameraCaptureView: UIViewControllerRepresentable {
    let onCapture: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let parent: CameraCaptureView
        init(_ parent: CameraCaptureView) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let img = info[.originalImage] as? UIImage {
                parent.onCapture(img)
            }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.dismiss()
        }
    }
}
