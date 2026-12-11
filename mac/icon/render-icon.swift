// Renders the Flisk Code app icon (1024x1024 PNG) from the real logo, code.svg (viewBox 64x64): the full square drawn
// 824px wide on the standard macOS icon canvas, 100px transparent margin. Usage: render-icon <code.svg> <out.png>
import AppKit
let S = 1024, inset = 100
guard CommandLine.arguments.count > 2, let svg = NSImage(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])) else { fputs("cannot read svg\n", stderr); exit(1) }
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: S, pixelsHigh: S, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSGraphicsContext.current!.imageInterpolation = .high
svg.draw(in: NSRect(x: inset, y: inset, width: S - 2*inset, height: S - 2*inset))
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
