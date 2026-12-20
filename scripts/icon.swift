import AppKit

// DualLeaf — Scheme C: Scholarly Indigo Ink Cards (En / 中 + Amber write-back orb)
func cgColor(_ hex: Int, alpha: CGFloat = 1.0) -> CGColor {
  CGColor(
    red: CGFloat((hex >> 16) & 255) / 255.0,
    green: CGFloat((hex >> 8) & 255) / 255.0,
    blue: CGFloat(hex & 255) / 255.0,
    alpha: alpha)
}

func nsColor(_ hex: Int, alpha: CGFloat = 1.0) -> NSColor {
  NSColor(
    calibratedRed: CGFloat((hex >> 16) & 255) / 255.0,
    green: CGFloat((hex >> 8) & 255) / 255.0,
    blue: CGFloat(hex & 255) / 255.0,
    alpha: alpha)
}

func drawGradientRoundedRect(
  _ c: CGContext, rect: CGRect, radius: CGFloat, topHex: Int, bottomHex: Int,
  diagonal: Bool = false
) {
  c.saveGState()
  let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
  c.addPath(path)
  c.clip()
  let space = CGColorSpaceCreateDeviceRGB()
  let colors = [cgColor(topHex), cgColor(bottomHex)] as CFArray
  if let grad = CGGradient(colorsSpace: space, colors: colors, locations: [0, 1]) {
    let start = CGPoint(x: rect.minX, y: rect.maxY)
    let end = diagonal ? CGPoint(x: rect.maxX, y: rect.minY) : CGPoint(x: rect.minX, y: rect.minY)
    c.drawLinearGradient(grad, start: start, end: end, options: [])
  }
  c.restoreGState()
}

func renderIcon(pixels n: Int) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: n, pixelsHigh: n, bitsPerSample: 8, samplesPerPixel: 4,
    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  let ctx = NSGraphicsContext(bitmapImageRep: rep)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = ctx
  let c = ctx.cgContext
  let s = CGFloat(n) / 1024.0
  c.scaleBy(x: s, y: s)

  // Helper: convert SVG top-down rect (x, y, w, h) to CoreGraphics bottom-up rect
  func svgRect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
    CGRect(x: x, y: 1024 - y - h, width: w, height: h)
  }

  // 1. macOS Squircle Base (deep scholarly indigo gradient)
  let baseRect = svgRect(64, 64, 896, 896)
  drawGradientRoundedRect(c, rect: baseRect, radius: 205, topHex: 0x283B5C, bottomHex: 0x172338, diagonal: true)
  c.saveGState()
  c.setStrokeColor(cgColor(0xFFFFFF, alpha: 0.14))
  c.setLineWidth(5)
  c.addPath(CGPath(roundedRect: svgRect(68, 68, 888, 888), cornerWidth: 201, cornerHeight: 201, transform: nil))
  c.strokePath()
  c.restoreGState()

  // 2. Back Card: English Manuscript (ivory)
  let backRect = svgRect(198, 210, 388, 510)
  c.saveGState()
  c.setShadow(offset: CGSize(width: 0, height: -20 * s), blur: 32 * s, color: cgColor(0x0B1220, alpha: 0.42))
  c.setFillColor(cgColor(0xE6E0D4))
  c.addPath(CGPath(roundedRect: backRect, cornerWidth: 44, cornerHeight: 44, transform: nil))
  c.fillPath()
  c.restoreGState()
  drawGradientRoundedRect(c, rect: backRect, radius: 44, topHex: 0xECE7DC, bottomHex: 0xDBD4C6)

  // Back Card Text & Lines
  if n >= 64 {
    let enFont = NSFont(name: "Georgia-Bold", size: 112) ?? NSFont.boldSystemFont(ofSize: 112)
    let enStr = NSAttributedString(
      string: "En",
      attributes: [.font: enFont, .foregroundColor: nsColor(0x20304B)])
    enStr.draw(at: NSPoint(x: 256, y: 1024 - 368))
  }
  for (y, w, hex, a): (CGFloat, CGFloat, Int, CGFloat) in [
    (396, 234, 0x20304B, 0.22),
    (440, 184, 0x20304B, 0.16),
    (484, 212, 0x20304B, 0.16),
    (544, 154, 0x3C8D63, 0.34),
  ] {
    c.setFillColor(cgColor(hex, alpha: a))
    let h: CGFloat = hex == 0x3C8D63 ? 22 : 18
    c.addPath(CGPath(roundedRect: svgRect(260, y, w, h), cornerWidth: h / 2, cornerHeight: h / 2, transform: nil))
    c.fillPath()
  }

  // 3. Front Card: Chinese Intuitive Reading & Annotation (warm white)
  let frontRect = svgRect(438, 304, 388, 510)
  c.saveGState()
  c.setShadow(offset: CGSize(width: 0, height: -22 * s), blur: 36 * s, color: cgColor(0x0B1220, alpha: 0.45))
  c.setFillColor(cgColor(0xFFFDF9))
  c.addPath(CGPath(roundedRect: frontRect, cornerWidth: 44, cornerHeight: 44, transform: nil))
  c.fillPath()
  c.restoreGState()
  drawGradientRoundedRect(c, rect: frontRect, radius: 44, topHex: 0xFFFDF9, bottomHex: 0xF5F1E8)

  if n >= 64 {
    let zhFont =
      NSFont(name: "SongtiSC-Bold", size: 112)
      ?? NSFont(name: "STSongti-SC-Bold", size: 112)
      ?? NSFont.boldSystemFont(ofSize: 112)
    let zhStr = NSAttributedString(
      string: "中",
      attributes: [.font: zhFont, .foregroundColor: nsColor(0x1D2026)])
    zhStr.draw(at: NSPoint(x: 500, y: 1024 - 472))
  }
  for (y, w, a): (CGFloat, CGFloat, CGFloat) in [
    (496, 246, 0.20),
    (540, 198, 0.14),
    (652, 174, 0.14),
  ] {
    c.setFillColor(cgColor(0x1D2026, alpha: a))
    c.addPath(CGPath(roundedRect: svgRect(504, y, w, 18), cornerWidth: 9, cornerHeight: 9, transform: nil))
    c.fillPath()
  }
  // Amber Annotation Highlight Pill
  drawGradientRoundedRect(
    c, rect: svgRect(504, 592, 236, 32), radius: 16, topHex: 0xE8A44E, bottomHex: 0xC47420,
    diagonal: true)

  // 4. Write-back Sync Orb on Overlap
  let orbRect = svgRect(446 - 54, 596 - 54, 108, 108)
  c.saveGState()
  c.setShadow(offset: CGSize(width: 0, height: -8 * s), blur: 16 * s, color: cgColor(0x0B1220, alpha: 0.28))
  c.setFillColor(cgColor(0xFFFDF9))
  c.fillEllipse(in: orbRect.insetBy(dx: -10, dy: -10))
  c.restoreGState()

  c.saveGState()
  c.addEllipse(in: orbRect)
  c.clip()
  let space = CGColorSpaceCreateDeviceRGB()
  let orbColors = [cgColor(0xE8A44E), cgColor(0xC47420)] as CFArray
  if let grad = CGGradient(colorsSpace: space, colors: orbColors, locations: [0, 1]) {
    c.drawLinearGradient(
      grad,
      start: CGPoint(x: orbRect.minX, y: orbRect.maxY),
      end: CGPoint(x: orbRect.maxX, y: orbRect.minY),
      options: [])
  }
  c.restoreGState()

  // Crisp left-pointing write-back arrow (ZH -> EN)
  c.saveGState()
  c.setStrokeColor(cgColor(0xFFFFFF))
  c.setLineWidth(14)
  c.setLineCap(.round)
  c.setLineJoin(.round)
  let cy: CGFloat = 1024 - 596
  c.move(to: CGPoint(x: 468, y: cy))
  c.addLine(to: CGPoint(x: 424, y: cy))
  c.move(to: CGPoint(x: 440, y: cy + 18))
  c.addLine(to: CGPoint(x: 422, y: cy))
  c.addLine(to: CGPoint(x: 440, y: cy - 18))
  c.strokePath()
  c.restoreGState()

  NSGraphicsContext.restoreGraphicsState()
  return rep
}

let outDir = CommandLine.arguments[1]
for size in [16, 32, 128, 256, 512] {
  for scale in [1, 2] {
    let rep = renderIcon(pixels: size * scale)
    let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
    try rep.representation(using: .png, properties: [:])!.write(
      to: URL(fileURLWithPath: outDir + "/" + name))
  }
}

if CommandLine.arguments.count > 2 {
  let pngOut = CommandLine.arguments[2]
  let rep = renderIcon(pixels: 512)
  try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: pngOut))
}
