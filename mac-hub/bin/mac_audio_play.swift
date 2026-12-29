import Foundation
import AppKit
import CoreAudio

struct AudioDeviceInfo: Codable {
    let id: UInt32
    let name: String
    let uid: String
    let outputChannels: Int
}

func getOutputDevices() -> [AudioDeviceInfo] {
    var propAddr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var dataSize: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &propAddr, 0, nil, &dataSize) == noErr else {
        return []
    }
    let count = Int(dataSize) / MemoryLayout<AudioDeviceID>.size
    var deviceIDs = [AudioDeviceID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &propAddr, 0, nil, &dataSize, &deviceIDs) == noErr else {
        return []
    }

    var result: [AudioDeviceInfo] = []
    for devID in deviceIDs {
        var streamAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        var streamSize: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(devID, &streamAddr, 0, nil, &streamSize) == noErr, streamSize > 0 else {
            continue
        }
        let rawPtr = UnsafeMutableRawPointer.allocate(byteCount: Int(streamSize), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { rawPtr.deallocate() }
        let bufListPtr = rawPtr.assumingMemoryBound(to: AudioBufferList.self)
        guard AudioObjectGetPropertyData(devID, &streamAddr, 0, nil, &streamSize, bufListPtr) == noErr else {
            continue
        }
        let buffers = UnsafeMutableAudioBufferListPointer(bufListPtr)
        var outCh = 0
        for b in buffers { outCh += Int(b.mNumberChannels) }
        if outCh <= 0 { continue }

        var nameAddr = AudioObjectPropertyAddress(
            mSelector: kAudioObjectPropertyName,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var unmanagedName: Unmanaged<CFString>?
        var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        _ = AudioObjectGetPropertyData(devID, &nameAddr, 0, nil, &nameSize, &unmanagedName)
        let name = (unmanagedName?.takeRetainedValue() as String?) ?? ""

        var uidAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceUID,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var unmanagedUid: Unmanaged<CFString>?
        var uidSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        _ = AudioObjectGetPropertyData(devID, &uidAddr, 0, nil, &uidSize, &unmanagedUid)
        let uid = (unmanagedUid?.takeRetainedValue() as String?) ?? ""

        result.append(AudioDeviceInfo(id: devID, name: name, uid: uid, outputChannels: outCh))
    }
    return result
}

func getDefaultOutputDeviceID() -> AudioDeviceID {
    var propAddr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var devID = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    _ = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &propAddr, 0, nil, &size, &devID)
    return devID
}

final class PlaybackTracker: NSObject, NSSoundDelegate {
    var remaining: Int
    init(count: Int) { self.remaining = count }
    func sound(_ sound: NSSound, didFinishPlaying flag: Bool) {
        remaining -= 1
    }
}

let args = CommandLine.arguments
let allDevices = getOutputDevices()

if args.contains("--list") {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(allDevices), let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("[]")
    }
    exit(0)
}

var filePath = ""
var deviceNames: [String] = []
var volume: Float = 1.0
var allowFallback = false

var i = 1
while i < args.count {
    switch args[i] {
    case "--file":
        if i + 1 < args.count { filePath = args[i + 1]; i += 1 }
    case "--device":
        if i + 1 < args.count { deviceNames.append(args[i + 1]); i += 1 }
    case "--devices":
        if i + 1 < args.count {
            deviceNames.append(contentsOf: args[i + 1].split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })
            i += 1
        }
    case "--volume":
        if i + 1 < args.count, let v = Float(args[i + 1]) { volume = v; i += 1 }
    case "--fallback":
        allowFallback = true
    default:
        break
    }
    i += 1
}

guard !filePath.isEmpty else {
    fputs("Usage: mac_audio_play --list | --file <path> [--devices \"name1,name2\"] [--volume 1.0] [--fallback]\n", stderr)
    exit(2)
}

let fileURL = URL(fileURLWithPath: filePath)
guard FileManager.default.fileExists(atPath: filePath) else {
    fputs("ERR: file not found: \(filePath)\n", stderr)
    exit(1)
}

var matched: [AudioDeviceInfo] = []
var seenIDs = Set<AudioDeviceID>()
for wanted in deviceNames {
    let low = wanted.lowercased()
    if let exact = allDevices.first(where: { $0.name.lowercased() == low && !seenIDs.contains($0.id) }) {
        matched.append(exact)
        seenIDs.insert(exact.id)
    } else if let partial = allDevices.first(where: { $0.name.lowercased().contains(low) && !seenIDs.contains($0.id) }) {
        matched.append(partial)
        seenIDs.insert(partial.id)
    }
}

if matched.isEmpty && (deviceNames.isEmpty || allowFallback) {
    let defID = getDefaultOutputDeviceID()
    if let defDev = allDevices.first(where: { $0.id == defID }) {
        matched.append(defDev)
    } else if let first = allDevices.first {
        matched.append(first)
    }
}

guard !matched.isEmpty else {
    print("{\"ok\":false,\"error\":\"no-matching-device\",\"played\":[]}")
    exit(1)
}

var sounds: [NSSound] = []
var playedNames: [String] = []
var maxDuration: TimeInterval = 0

for dev in matched {
    guard let s = NSSound(contentsOf: fileURL, byReference: true) else { continue }
    s.playbackDeviceIdentifier = NSSound.PlaybackDeviceIdentifier(dev.uid)
    s.volume = max(0.0, min(1.0, volume))
    sounds.append(s)
    playedNames.append(dev.name)
    if s.duration > maxDuration { maxDuration = s.duration }
}

if sounds.isEmpty {
    print("{\"ok\":false,\"error\":\"sound-load-failed\",\"played\":[]}")
    exit(1)
}

let tracker = PlaybackTracker(count: sounds.count)
var startedCount = 0
for s in sounds {
    s.delegate = tracker
    if s.play() {
        startedCount += 1
    } else {
        tracker.remaining -= 1
    }
}

if startedCount == 0 {
    print("{\"ok\":false,\"error\":\"play-start-failed\",\"played\":[]}")
    exit(1)
}

let deadline = Date().addingTimeInterval(max(1.5, maxDuration + 2.5))
while tracker.remaining > 0 && Date() < deadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.08))
}
// Brief drain tail so Bluetooth A2DP finishes the final syllables cleanly
RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.25))

let outObj: [String: Any] = [
    "ok": true,
    "played": playedNames,
    "durationSec": round(maxDuration * 100) / 100
]
if let data = try? JSONSerialization.data(withJSONObject: outObj), let str = String(data: data, encoding: .utf8) {
    print(str)
}
exit(0)
