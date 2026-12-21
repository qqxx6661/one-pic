import Foundation
import Vision
import ImageIO
import Darwin

// The worker gets only a pinned file (HEIF) or a bounded decoded frame (OCR).
let args = CommandLine.arguments
guard args.count == 3 else { exit(2) }
_ = nice(10)
let output = FileHandle.standardOutput
if args[1] == "photo" {
    let file = FileHandle(fileDescriptor: 3)
    var s = stat()
    guard let edge = Int(args[2]), (1...2240).contains(edge), fstat(3, &s) == 0, s.st_size > 0,
          s.st_size < 100 * 1024 * 1024, let data = try file.read(upToCount: Int(s.st_size)),
          let source = CGImageSourceCreateWithData(data as CFData,nil),
          let bitmap = CGImageSourceCreateThumbnailAtIndex(source,CGImageSourceGetPrimaryImageIndex(source),[
            kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceCreateThumbnailWithTransform:true,
            kCGImageSourceThumbnailMaxPixelSize:edge
          ] as CFDictionary) else { exit(3) }
    let jpeg = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(jpeg,"public.jpeg" as CFString,1,nil) else { exit(4) }
    CGImageDestinationAddImage(dest,bitmap,[kCGImageDestinationLossyCompressionQuality:0.85] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { exit(5) }
    output.write(jpeg as Data)
} else if args[1] == "ocr" {
    guard let data = try FileHandle.standardInput.readToEnd(), data.count <= 4194304 else { exit(6) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = args[2] == "enhanced"
    request.recognitionLanguages = ["zh-Hans","en-US"]
    try VNImageRequestHandler(data: data, options: [:]).perform([request])
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first }.filter { $0.confidence >= 0.45 }
    let text = String(lines.map(\.string).joined(separator:"\n").prefix(8192))
    output.write(try JSONSerialization.data(withJSONObject:["text":text, "confidence":lines.map(\.confidence).min() ?? 0] as [String:Any]))
} else { exit(2) }
