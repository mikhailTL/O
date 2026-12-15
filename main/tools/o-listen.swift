// O's ear on a Mac: on-device speech recognition, streamed as JSON lines on stdout.
//
// Built once by main/voice.js (swiftc, from the Xcode command-line tools) into O's data folder. Runs until
// stdin closes or it is killed. Nothing leaves the machine: `requiresOnDeviceRecognition` is set whenever the
// recognizer supports it, and the process says so in its first line.
//
//   {"ready":true,"onDevice":true,"locale":"en-US"}
//   {"partial":"rename the lab photos by"}      the whole utterance so far
//   {"level":0.12}                               microphone level, 0..1, a few times a second
//   {"error":"..."}                              permission or recognizer problems
//
// Permissions: Microphone and Speech Recognition are asked for on first run (System Settings → Privacy &
// Security). On "denied" the process prints an error line and exits 2.

import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: data, encoding: .utf8) {
        print(s)
        fflush(stdout)
    }
}

let localeId = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : Locale.current.identifier
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer() else {
    emit(["error": "no speech recognizer for \(localeId)"]); exit(2)
}

let group = DispatchGroup()
group.enter()
var speechOK = false
SFSpeechRecognizer.requestAuthorization { status in
    speechOK = status == .authorized
    group.leave()
}
group.wait()
if !speechOK { emit(["error": "Speech Recognition is not allowed for O: System Settings → Privacy & Security → Speech Recognition"]); exit(2) }

group.enter()
var micOK = false
AVCaptureDevice.requestAccess(for: .audio) { ok in micOK = ok; group.leave() }
group.wait()
if !micOK { emit(["error": "Microphone access is not allowed for O: System Settings → Privacy & Security → Microphone"]); exit(2) }

let engine = AVAudioEngine()
let request = SFSpeechAudioBufferRecognitionRequest()
request.shouldReportPartialResults = true
if #available(macOS 10.15, *) {
    if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
}
if #available(macOS 13, *) { request.addsPunctuation = true }

let input = engine.inputNode
let format = input.outputFormat(forBus: 0)
var lastLevel = Date()
input.installTap(onBus: 0, bufferSize: 2048, format: format) { buffer, _ in
    request.append(buffer)
    if Date().timeIntervalSince(lastLevel) > 0.25, let ch = buffer.floatChannelData?[0] {
        let n = Int(buffer.frameLength)
        var sum: Float = 0
        for i in 0..<n { sum += ch[i] * ch[i] }
        let rms = n > 0 ? sqrt(sum / Float(n)) : 0
        emit(["level": min(1.0, Double(rms) * 8)])
        lastLevel = Date()
    }
}
engine.prepare()
do { try engine.start() } catch { emit(["error": "audio engine: \(error.localizedDescription)"]); exit(2) }

var onDevice = false
if #available(macOS 10.15, *) { onDevice = request.requiresOnDeviceRecognition }
emit(["ready": true, "onDevice": onDevice, "locale": recognizer.locale.identifier])

let task = recognizer.recognitionTask(with: request) { result, error in
    if let r = result { emit(["partial": r.bestTranscription.formattedString, "final": r.isFinal]) }
    if let e = error {
        emit(["error": e.localizedDescription])
        engine.stop(); input.removeTap(onBus: 0); exit(1)
    }
}

// Stop when stdin closes (O ended the session) — or on a line "stop".
DispatchQueue.global().async {
    while let line = readLine() { if line.trimmingCharacters(in: .whitespaces) == "stop" { break } }
    task.finish()
    engine.stop(); input.removeTap(onBus: 0)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { exit(0) }
}
RunLoop.main.run()
