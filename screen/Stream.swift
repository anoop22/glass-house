// Its screen as live video (Stage 23). VNC sends the Studio's screen as lossless pixel blocks that the
// viewer unpacks in JavaScript, which lagged over Wi-Fi (about 2.4 MB/s while anything moved). Here the
// screen is captured with ScreenCaptureKit and encoded as H.264 by the Mac's video hardware, as Apple's
// own Screen Sharing does, and the viewers play it with the browser's video decoder. Only the picture
// comes this way: the pointer and keys still go through Screen Sharing.
//
// The keeper is the only client: it connects to 127.0.0.1:4875 (loopback, never the network) and passes
// each message on to the viewers over its tokened door. A message is a 4-byte big-endian length, then:
//   1 byte kind (1 = config, 2 = key frame, 3 = frame), 8 bytes big-endian microseconds, the payload.
// A config's payload is JSON {codec, width, height, description (base64 avcC)}; a frame's is the
// access unit in AVCC form (length-prefixed NAL units), which is what WebCodecs takes with that
// description.
import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit
import VideoToolbox

let STREAM_PORT = UInt16(ProcessInfo.processInfo.environment["GLASS_HOUSE_STREAM_PORT"] ?? "4875") ?? 4875

final class Streamer: NSObject, SCStreamOutput, SCStreamDelegate {
    private let q = DispatchQueue(label: "glasshouse.stream")
    private var clients: [Int32] = []
    private var stream: SCStream?
    private var session: VTCompressionSession?
    private var size = (w: 0, h: 0)
    private var config: Data?
    private var wantKey = true
    private var frames = 0, bytes = 0, since = Date()

    // ------------------------------------------------------------ clients
    func add(_ fd: Int32) {
        q.async {
            self.clients.append(fd)
            log("stream: viewer joined (\(self.clients.count))")
            self.wantKey = true
            if let c = self.config { self.send(c, to: [fd]) }
            if self.stream == nil { self.start() }
        }
    }

    private func send(_ msg: Data, to fds: [Int32]) {
        var gone: [Int32] = []
        for fd in fds {
            var ok = true
            msg.withUnsafeBytes { p in
                var off = 0
                while off < msg.count {
                    let n = write(fd, p.baseAddress! + off, msg.count - off)
                    if n <= 0 { ok = false; break }
                    off += n
                }
            }
            if !ok { gone.append(fd) }
        }
        if !gone.isEmpty {
            for fd in gone { close(fd) }
            clients.removeAll { gone.contains($0) }
            log("stream: viewer left (\(clients.count))")
            if clients.isEmpty { stop() }
        }
    }

    private func message(_ kind: UInt8, _ payload: Data, at us: UInt64) -> Data {
        var m = Data(capacity: payload.count + 13)
        var len = UInt32(payload.count + 9).bigEndian
        m.append(Data(bytes: &len, count: 4))
        m.append(kind)
        var t = us.bigEndian
        m.append(Data(bytes: &t, count: 8))
        m.append(payload)
        return m
    }

    // ------------------------------------------------------------ capture
    private func start() {
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard let display = content.displays.first(where: { $0.displayID == mainDisplay() }) ?? content.displays.first else {
                    throw Fail(message: "no display to stream")
                }
                let cfg = SCStreamConfiguration()
                cfg.width = display.width
                cfg.height = display.height
                cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
                cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
                cfg.showsCursor = true
                cfg.queueDepth = 4
                let s = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: cfg, delegate: self)
                try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: q)
                try await s.startCapture()
                q.async {
                    self.stream = s
                    log("stream: capturing \(display.width)x\(display.height) at up to 30 fps")
                }
            } catch {
                log("stream: could not start: \(error.localizedDescription)")
                q.async { for fd in self.clients { close(fd) }; self.clients = [] }
            }
        }
    }

    private func stop() {
        let s = stream
        stream = nil
        if let v = session { VTCompressionSessionInvalidate(v) }
        session = nil
        config = nil
        size = (0, 0)
        Task { try? await s?.stopCapture() }
        log("stream: stopped (no viewers)")
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        log("stream: capture stopped: \(error.localizedDescription)")
        q.async {
            self.stream = nil
            if !self.clients.isEmpty { self.start() }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid, let px = sb.imageBuffer else { return }
        // ScreenCaptureKit sends idle and blank frames too; only complete ones carry a picture
        if let att = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
           let raw = att[.status] as? Int, let st = SCFrameStatus(rawValue: raw), st != .complete { return }
        let w = CVPixelBufferGetWidth(px), h = CVPixelBufferGetHeight(px)
        if session == nil || size.w != w || size.h != h { makeEncoder(w, h) }
        guard let v = session else { return }
        var props: CFDictionary?
        if wantKey {
            props = [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary
            wantKey = false
        }
        VTCompressionSessionEncodeFrame(v, imageBuffer: px, presentationTimeStamp: sb.presentationTimeStamp,
                                        duration: .invalid, frameProperties: props, infoFlagsOut: nil) { [weak self] status, _, out in
            guard status == noErr, let out = out, let self = self else { return }
            self.q.async { self.encoded(out) }
        }
    }

    // ------------------------------------------------------------ encoding
    private func makeEncoder(_ w: Int, _ h: Int) {
        if let v = session { VTCompressionSessionInvalidate(v) }
        session = nil
        config = nil
        size = (w, h)
        var s: VTCompressionSession?
        let spec = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true] as CFDictionary
        let err = VTCompressionSessionCreate(allocator: nil, width: Int32(w), height: Int32(h), codecType: kCMVideoCodecType_H264,
                                             encoderSpecification: spec, imageBufferAttributes: nil, compressedDataAllocator: nil,
                                             outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        guard err == noErr, let v = s else { log("stream: no H.264 encoder (\(err))"); return }
        func set(_ k: CFString, _ val: CFTypeRef) { VTSessionSetProperty(v, key: k, value: val) }
        set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel)
        set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set(kVTCompressionPropertyKey_ExpectedFrameRate, 30 as CFNumber)
        // text on a screen needs more bits than a film; 6 Mbit/s at 1280x720 keeps it sharp, and an
        // unchanging screen sends almost nothing (ScreenCaptureKit only sends frames that changed)
        set(kVTCompressionPropertyKey_AverageBitRate, Int(Double(w * h) * 6.5) as CFNumber)
        set(kVTCompressionPropertyKey_MaxKeyFrameInterval, 120 as CFNumber)
        set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 4 as CFNumber)
        VTCompressionSessionPrepareToEncodeFrames(v)
        session = v
        wantKey = true
        log("stream: H.264 encoder ready for \(w)x\(h)")
    }

    private func encoded(_ sb: CMSampleBuffer) {
        guard let block = sb.dataBuffer, let fmt = sb.formatDescription else { return }
        let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]]
        let key = !((atts?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
        let us = UInt64(max(0, sb.presentationTimeStamp.seconds) * 1_000_000)
        // sent again only when it changes (a new size), compared without its timestamp
        if key, let c = configMessage(fmt, at: us), c.dropFirst(13) != config?.dropFirst(13) {
            config = c
            send(c, to: clients)
        }
        var len = 0
        var ptr: UnsafeMutablePointer<CChar>?
        guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &len, dataPointerOut: &ptr) == noErr,
              let p = ptr else { return }
        let au = Data(bytes: p, count: len)
        send(message(key ? 2 : 3, au, at: us), to: clients)
        frames += 1
        bytes += len
        if Date().timeIntervalSince(since) >= 30 {
            log("stream: \(frames) frames, \(bytes / 1024) KB in the last \(Int(Date().timeIntervalSince(since))) s to \(clients.count) viewer(s)")
            frames = 0; bytes = 0; since = Date()
        }
    }

    // the decoder's description (avcC) and the codec string WebCodecs wants, from the encoder's SPS
    private func configMessage(_ fmt: CMFormatDescription, at us: UInt64) -> Data? {
        guard let ext = CMFormatDescriptionGetExtensions(fmt) as? [String: Any],
              let atoms = ext[kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms as String] as? [String: Any],
              let avcC = atoms["avcC"] as? Data, avcC.count > 4 else { return nil }
        let codec = String(format: "avc1.%02X%02X%02X", avcC[1], avcC[2], avcC[3])
        let dims = CMVideoFormatDescriptionGetDimensions(fmt)
        let json: [String: Any] = ["codec": codec, "width": Int(dims.width), "height": Int(dims.height), "description": avcC.base64EncodedString()]
        guard let body = try? JSONSerialization.data(withJSONObject: json) else { return nil }
        return message(1, body, at: us)
    }
}

let streamer = Streamer()

// One listener on loopback; each connection is a viewer (in practice the keeper, once per viewer).
func serveStream() {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    var yes: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = STREAM_PORT.bigEndian
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    let bound = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    guard bound == 0, listen(fd, 8) == 0 else { log("stream: cannot listen on 127.0.0.1:\(STREAM_PORT)"); return }
    log("stream: listening on 127.0.0.1:\(STREAM_PORT)")
    while true {
        let c = accept(fd, nil, nil)
        if c < 0 { continue }
        var one: Int32 = 1
        setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        streamer.add(c)
    }
}
