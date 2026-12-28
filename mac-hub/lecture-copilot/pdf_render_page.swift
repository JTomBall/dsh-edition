import Foundation
import PDFKit
import AppKit

let args = CommandLine.arguments
if args.count < 4 {
    fputs("Usage: pdf_render_page <pdfPath> <1-based-page> <outJpgPath> [widthPx]\n", stderr)
    exit(2)
}
let pdfPath = args[1]
let pageNum = Int(args[2]) ?? 1
let outPath = args[3]
let targetWidth = CGFloat(Int(args.count > 4 ? args[4] : "1240") ?? 1240)

guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)) else {
    fputs("Failed to open PDF\n", stderr)
    exit(1)
}
let idx = pageNum - 1
guard idx >= 0, idx < doc.pageCount, let page = doc.page(at: idx) else {
    fputs("Page out of range (1..\(doc.pageCount))\n", stderr)
    exit(1)
}
let bounds = page.bounds(for: .mediaBox)
let scale = targetWidth / max(bounds.width, 1)
let outW = Int(round(bounds.width * scale))
let outH = Int(round(bounds.height * scale))

guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: outW,
    pixelsHigh: outH,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("Failed to create bitmap\n", stderr)
    exit(1)
}

NSGraphicsContext.saveGraphicsState()
if let nsCtx = NSGraphicsContext(bitmapImageRep: rep) {
    NSGraphicsContext.current = nsCtx
    let cg = nsCtx.cgContext
    cg.setFillColor(NSColor.white.cgColor)
    cg.fill(CGRect(x: 0, y: 0, width: outW, height: outH))
    cg.scaleBy(x: scale, y: scale)
    cg.translateBy(x: -bounds.origin.x, y: -bounds.origin.y)
    page.draw(with: .mediaBox, to: cg)
    nsCtx.flushGraphics()
}
NSGraphicsContext.restoreGraphicsState()

guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.82]) else {
    fputs("Failed to encode JPEG\n", stderr)
    exit(1)
}
try data.write(to: URL(fileURLWithPath: outPath))
print("OK \(outW)x\(outH) \(data.count) bytes")
