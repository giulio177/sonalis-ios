import ExpoModulesCore
import UIKit

/// Dominant color of an artwork file, for the full player's background (like Apple Music).
/// The image is drawn into a 24x24 bitmap; pixels are weighted by saturation and brightness, so a colorful
/// area beats a large gray or black one. Returns `#rrggbb`, or nil when the file cannot be read.
public class ArtworkColorModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ArtworkColor")

    AsyncFunction("dominantColor") { (uri: String) -> String? in
      let path = URL(string: uri)?.isFileURL == true ? URL(string: uri)!.path : uri
      guard let image = UIImage(contentsOfFile: path)?.cgImage else {
        return nil
      }
      return ArtworkColorModule.dominant(image)
    }
  }

  static func dominant(_ image: CGImage) -> String? {
    let side = 24
    var pixels = [UInt8](repeating: 0, count: side * side * 4)
    guard let context = CGContext(
      data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
      return nil
    }
    context.interpolationQuality = .medium
    context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))

    // Hue buckets: the bucket with the most weight wins, then its pixels are averaged.
    let buckets = 12
    var weight = [Double](repeating: 0, count: buckets)
    var sums = [[Double]](repeating: [0, 0, 0], count: buckets)
    var plain: [Double] = [0, 0, 0]
    for i in stride(from: 0, to: pixels.count, by: 4) {
      let r = Double(pixels[i]) / 255, g = Double(pixels[i + 1]) / 255, b = Double(pixels[i + 2]) / 255
      plain[0] += r; plain[1] += g; plain[2] += b
      let color = UIColor(red: r, green: g, blue: b, alpha: 1)
      var hue: CGFloat = 0, saturation: CGFloat = 0, brightness: CGFloat = 0
      color.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: nil)
      let w = Double(saturation) * Double(brightness) * Double(brightness)
      guard w > 0.02 else { continue }
      let bucket = min(buckets - 1, Int(Double(hue) * Double(buckets)))
      weight[bucket] += w
      sums[bucket][0] += r * w; sums[bucket][1] += g * w; sums[bucket][2] += b * w
    }
    var rgb: [Double]
    if let best = weight.indices.max(by: { weight[$0] < weight[$1] }), weight[best] > 0.5 {
      rgb = sums[best].map { $0 / weight[best] }
    } else {
      // Black and white artwork: its average gray.
      let count = Double(side * side)
      rgb = plain.map { $0 / count }
    }
    let hex = rgb.map { String(format: "%02x", Int(max(0, min(1, $0)) * 255)) }.joined()
    return "#\(hex)"
  }
}
