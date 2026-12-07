// Prints face boxes (normalised, top-left origin) for each image as JSON, using macOS Vision.
import Vision; import AppKit
var out: [String: [[Double]]] = [:]
for p in CommandLine.arguments.dropFirst() {
  guard let im = NSImage(contentsOfFile: p), let cg = im.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
  let r = VNDetectFaceRectanglesRequest(); try? VNImageRequestHandler(cgImage: cg).perform([r])
  out[(p as NSString).lastPathComponent] = (r.results ?? []).map { let b = $0.boundingBox; return [b.minX, 1 - b.maxY, b.width, b.height] }
}
print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
