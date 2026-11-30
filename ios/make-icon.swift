// Draws the phone app's icon: the Mac icon's two panes, stacked the way the phone shows them
// (its computer on top, the chat below). Run: swift make-icon.swift <out.png>
import AppKit
let size = 1024.0
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor(calibratedRed: 0.114, green: 0.208, blue: 0.341, alpha: 1).setFill()
NSRect(x: 0, y: 0, width: size, height: size).fill()
NSColor(calibratedWhite: 1, alpha: 0.22).setFill()
NSBezierPath(roundedRect: NSRect(x: 252, y: 540, width: 520, height: 300), xRadius: 52, yRadius: 52).fill()
NSColor(calibratedWhite: 1, alpha: 0.9).setFill()
NSBezierPath(roundedRect: NSRect(x: 252, y: 184, width: 520, height: 316), xRadius: 52, yRadius: 52).fill()
NSGraphicsContext.current = nil
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
