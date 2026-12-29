import Foundation
import Vision
import ImageIO

struct OcrItem: Codable {
    let text: String
    let confidence: Float
    let x0: Int
    let y0: Int
    let x1: Int
    let y1: Int
}

struct OcrResult: Codable {
    let ok: Bool
    let width: Int
    let height: Int
    let blocks: [OcrItem]
    let error: String?
}

func emit(_ res: OcrResult) {
    let enc = JSONEncoder()
    if let data = try? enc.encode(res), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

guard CommandLine.arguments.count >= 2 else {
    emit(OcrResult(ok: false, width: 0, height: 0, blocks: [], error: "missing image path"))
    exit(1)
}

let imgPath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: imgPath)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    emit(OcrResult(ok: false, width: 0, height: 0, blocks: [], error: "cannot load image"))
    exit(1)
}

let imgW = cgImage.width
let imgH = cgImage.height

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["ja-JP", "en-US", "ko-KR", "zh-Hans", "zh-Hant"]
if #available(macOS 13.0, *) {
    request.automaticallyDetectsLanguage = true
}

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
    let observations = request.results ?? []
    var items: [OcrItem] = []
    for obs in observations {
        guard let top = obs.topCandidates(1).first else { continue }
        let txt = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if txt.isEmpty { continue }
        let bb = obs.boundingBox
        // Vision origin is bottom-left; convert to top-left pixel coordinates
        let x0 = max(0, Int(floor(bb.origin.x * CGFloat(imgW))))
        let x1 = min(imgW, Int(ceil((bb.origin.x + bb.size.width) * CGFloat(imgW))))
        let y0 = max(0, Int(floor((1.0 - bb.origin.y - bb.size.height) * CGFloat(imgH))))
        let y1 = min(imgH, Int(ceil((1.0 - bb.origin.y) * CGFloat(imgH))))
        if x1 > x0 && y1 > y0 {
            items.append(OcrItem(text: txt, confidence: top.confidence, x0: x0, y0: y0, x1: x1, y1: y1))
        }
    }
    emit(OcrResult(ok: true, width: imgW, height: imgH, blocks: items, error: nil))
} catch {
    emit(OcrResult(ok: false, width: imgW, height: imgH, blocks: [], error: error.localizedDescription))
    exit(1)
}
