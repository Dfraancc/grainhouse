// Draws the Grainhouse app icon (1024 px PNG): graphite tile with a colour-grading wheel
// (hue ring, crosshair, warm-shifted ball) and a thin amber S-curve through it.
// Usage: swift app/makeicon.swift out.png
import AppKit

let S: CGFloat = 1024
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

// graphite tile, lighter at the top like a panel
let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 185, yRadius: 185)
NSGradient(starting: NSColor(calibratedWhite: 0.20, alpha: 1), ending: NSColor(calibratedWhite: 0.11, alpha: 1))!.draw(in: tile, angle: -90)
NSColor(calibratedWhite: 1, alpha: 0.06).setStroke(); tile.lineWidth = 4; tile.stroke()

// hue ring in vectorscope order (R at about 103 degrees), drawn as short arcs
let c = NSPoint(x: 512, y: 512), R: CGFloat = 300
func rgb(_ x: CGFloat, _ y: CGFloat) -> NSColor { // Cb/Cr direction to a display colour, as in the app's wheels
    let r = 1.5748 * y, g = -0.1873 * x - 0.4681 * y, b = 1.8556 * x
    func f(_ v: CGFloat) -> CGFloat { max(0, min(1, 0.5 + 0.36 * v)) }
    return NSColor(calibratedRed: f(r), green: f(g), blue: f(b), alpha: 1)
}
for a in stride(from: 0.0, to: 360.0, by: 1.0) {
    let t = CGFloat(a) * .pi / 180
    let arc = NSBezierPath()
    arc.appendArc(withCenter: c, radius: R, startAngle: CGFloat(a) - 0.6, endAngle: CGFloat(a) + 1.2)
    arc.lineWidth = 34; rgb(cos(t), sin(t)).setStroke(); arc.stroke()
}
// wheel face
NSColor(calibratedWhite: 0.075, alpha: 1).setFill()
NSBezierPath(ovalIn: NSRect(x: c.x - R + 20, y: c.y - R + 20, width: 2 * (R - 20), height: 2 * (R - 20))).fill()
NSColor(calibratedWhite: 1, alpha: 0.10).setStroke()
let cross = NSBezierPath()
cross.move(to: NSPoint(x: c.x - R + 60, y: c.y)); cross.line(to: NSPoint(x: c.x + R - 60, y: c.y))
cross.move(to: NSPoint(x: c.x, y: c.y - R + 60)); cross.line(to: NSPoint(x: c.x, y: c.y + R - 60))
cross.lineWidth = 6; cross.stroke()

// amber S-curve across the face
let amber = NSColor(calibratedRed: 0.878, green: 0.643, blue: 0.275, alpha: 1)
let s = NSBezierPath()
s.move(to: NSPoint(x: c.x - 190, y: c.y - 190))
s.curve(to: NSPoint(x: c.x + 190, y: c.y + 190), controlPoint1: NSPoint(x: c.x + 40, y: c.y - 200), controlPoint2: NSPoint(x: c.x - 40, y: c.y + 200))
s.lineWidth = 18; s.lineCapStyle = .round; amber.withAlphaComponent(0.9).setStroke(); s.stroke()

// ball pushed toward warm (orange), like a gain correction
let bx = c.x - 95, by = c.y + 70
NSColor(calibratedWhite: 0, alpha: 0.5).setFill()
NSBezierPath(ovalIn: NSRect(x: bx - 50, y: by - 56, width: 100, height: 100)).fill()
NSColor(calibratedWhite: 0.93, alpha: 1).setFill()
NSBezierPath(ovalIn: NSRect(x: bx - 44, y: by - 44, width: 88, height: 88)).fill()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
