import React, { useState, useEffect, useRef } from "react";
import { initializeApp } from "firebase/app";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  addDoc,
  updateDoc,
} from "firebase/firestore";
import {
  Video,
  Mic,
  MicOff,
  VideoOff,
  PhoneOff,
  Copy,
  Circle,
  Square,
  Download,
  Wifi,
  WifiOff,
  MonitorUp,
  MonitorOff,
  BrainCircuit,
  FileText, // New Icon for Summary
  CheckSquare,
  Bug,
  Smile,
  MessageSquare,
} from "lucide-react";

// --- Configuration ---
const API_URL = "http://localhost:8000";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_API_KEY,
  authDomain: import.meta.env.VITE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_SENDERID,
  appId: import.meta.env.VITE_APPID,
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const servers = {
  iceServers: [
    {
      urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"],
    },
  ],
};

export default function RetinaMVP() {
  // --- State ---
  const [mode, setMode] = useState("home");
  const [roomId, setRoomId] = useState("");
  const [joinId, setJoinId] = useState("");
  const [connectionStatus, setConnectionStatus] = useState("disconnected");

  // Media State
  const [webcamActive, setWebcamActive] = useState(false);
  const [micActive, setMicActive] = useState(true);
  const [videoActive, setVideoActive] = useState(true);
  const [screenShareActive, setScreenShareActive] = useState(false);

  // Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [downloadLink, setDownloadLink] = useState(null);

  // AI & VAD State
  const [aiAnalysis, setAiAnalysis] = useState("");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSwapped, setIsSwapped] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");

  // Phase 3: Summary State
  const [showSummary, setShowSummary] = useState(false);
  const [summaryData, setSummaryData] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);

  // --- Refs ---
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const peerConnection = useRef(null);
  const localStream = useRef(null);
  const remoteStream = useRef(null);
  const mediaRecorder = useRef(null);
  const chunksRef = useRef([]);
  const uploadWorker = useRef(null);
  const chunkIndexRef = useRef(0);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const speechIntervalRef = useRef(null);

  const recognitionRef = useRef(null);
  const transcriptBufferRef = useRef("");
  const rafIdRef = useRef(null); // New ref for requestAnimationFrame ID

  // --- Initialize Worker ---
  useEffect(() => {
    // 1. Worker
    uploadWorker.current = new Worker("/uploadWorker.js");
    uploadWorker.current.onmessage = (e) => {
      if (e.data.status === "error")
        console.error("Worker error:", e.data.error);
    };

    if ("webkitSpeechRecognition" in window || "SpeechRecognition" in window) {
      const SpeechRecognition =
        window.SpeechRecognition || window.webkitSpeechRecognition;
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = "en-US";
      let finalTranscript = "";

      recognition.onresult = (event) => {
        let interimTranscript = "";

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += transcript + " ";
            console.log("[Speech] Final transcript:", transcript);
          } else {
            interimTranscript += transcript;
          }
        }
        transcriptBufferRef.current = finalTranscript.trim();

        setLiveTranscript(
          interimTranscript || finalTranscript.slice(-60) || "Listening..."
        );
      };

      recognition.onerror = (event) => {
        console.error("[Speech Recognition] Error:", event.error);
        if (event.error === "not-allowed") {
          alert(
            "Microphone access denied. Please allow microphone permission."
          );
        }
      };
      recognition.onend = () => {
        console.log("[Speech Recognition] Ended — restarting...");
        try {
          recognition.start();
        } catch (e) {}
      };
      recognitionRef.current = recognition;
      if (mode === "room" && micActive) {
        recognition.start();
      }
    } else {
      console.error("SpeechRecognition not supported in this browser");
    }

    return () => {
      if (uploadWorker.current) uploadWorker.current.terminate();
      if (audioContextRef.current) audioContextRef.current.close();
      if (speechIntervalRef.current) clearInterval(speechIntervalRef.current);
      if (recognitionRef.current) recognitionRef.current.stop();
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    };
  }, []);

  // --- Mode Switching Logic ---
  useEffect(() => {
    if (mode === "room") {
      // Re-attach local stream
      if (localVideoRef.current && localStream.current) {
        localVideoRef.current.srcObject = localStream.current;
      }
      // Re-attach remote stream
      if (remoteVideoRef.current && remoteStream.current) {
        remoteVideoRef.current.srcObject = remoteStream.current;
      }
    }
  }, [mode, isSwapped]);

  // --- AI Capture Loop ---
  useEffect(() => {
    if (mode === "room") {
      speechIntervalRef.current = setInterval(async () => {
        console.log("[Interval Tick] Checking conditions...");
        console.log(screenShareActive);
        console.log(localVideoRef.current);
        if (screenShareActive && localVideoRef.current) {
          console.log("Triggering AI Visual Analysis...");
          await captureAndAnalyze();
        }
      }, 5000);
    }
    return () => clearInterval(speechIntervalRef.current);
  }, [mode, screenShareActive]);

  const setupVAD = (stream) => {
    if (audioContextRef.current) return;
    const audioContext = new (window.AudioContext ||
      window.webkitAudioContext)();
    const analyser = audioContext.createAnalyser();
    const microphone = audioContext.createMediaStreamSource(stream);

    analyser.smoothingTimeConstant = 0.8;
    analyser.fftSize = 1024;
    microphone.connect(analyser);

    const checkAudioLevel = () => {
      const array = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(array);
      const average = array.reduce((a, b) => a + b, 0) / array.length;
      setIsSpeaking(average > 20);
      rafIdRef.current = requestAnimationFrame(checkAudioLevel);
    };

    rafIdRef.current = requestAnimationFrame(checkAudioLevel);
    audioContextRef.current = audioContext;
    analyserRef.current = analyser;
  };

  const captureAndAnalyze = async () => {
    const videoElement = localVideoRef.current;
    if (!videoElement) return;
    console.log("[AI] captureAndAnalyze triggered");
    console.log("[AI] isSpeaking:", isSpeaking);
    console.log("[AI] screenShareActive:", screenShareActive);
    console.log(
      "[AI] transcriptBufferRef.current:",
      transcriptBufferRef.current
    );
    if (!screenShareActive || !localVideoRef.current?.videoWidth) {
      console.log("[AI] Conditions not met, skipping");
      return;
    }
    const verbalContext = transcriptBufferRef.current.trim();
    if (!verbalContext) return;
    const contextToSend = verbalContext;

    console.log("Sending Context to AI:", contextToSend);

    const canvas = document.createElement("canvas");
    canvas.width = videoElement.videoWidth;
    canvas.height = videoElement.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      async (blob) => {
        const formData = new FormData();
        formData.append("screenshot", blob, "screen.jpg");
        formData.append("prompt_context", contextToSend);
        formData.append("room_id", roomId);
        console.log(formData);
        try {
          const res = await fetch(`${API_URL}/analyze-context`, {
            method: "POST",
            body: formData,
          });
          const data = await res.json();
          if (data.analysis) {
            setAiAnalysis(data.analysis);
            transcriptBufferRef.current = "";
          }
        } catch (e) {
          console.error("AI Analysis failed", e);
        }
      },
      "image/jpeg",
      0.7
    );
  };

  const startWebcam = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      localStream.current = stream;
      remoteStream.current = new MediaStream();
      setWebcamActive(true);
      setupVAD(stream);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.start();
        } catch (e) {
          console.log("Recognition already started");
        }
      }
      return stream;
    } catch (err) {
      alert("Camera/Mic blocked");
      return null;
    }
  };

  // --- Phase 3: Generate Summary ---
  const endMeetingAndSummarize = async () => {
    stopRecording();
    setIsGenerating(true);
    setMode("summary"); // Switch to Summary View
    if (recognitionRef.current) recognitionRef.current.stop();
    // Call the Agent
    const formData = new FormData();
    formData.append("room_id", roomId);

    try {
      const res = await fetch(`${API_URL}/generate-summary`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      setSummaryData(data);
    } catch (e) {
      console.error("Summary failed", e);
    } finally {
      setIsGenerating(false);
    }
  };

  // --- Standard Logic ---
  const toggleScreenShare = async () => {
    if (screenShareActive) {
      const cameraStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      const videoTrack = cameraStream.getVideoTracks()[0];
      if (peerConnection.current) {
        const sender = peerConnection.current
          .getSenders()
          .find((s) => s.track.kind === "video");
        if (sender) sender.replaceTrack(videoTrack);
      }
      localStream.current = cameraStream;
      if (localVideoRef.current) localVideoRef.current.srcObject = cameraStream;
      setScreenShareActive(false);
    } else {
      try {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        const screenTrack = displayStream.getVideoTracks()[0];
        screenTrack.onended = () => toggleScreenShare();
        if (peerConnection.current) {
          const sender = peerConnection.current
            .getSenders()
            .find((s) => s.track.kind === "video");
          if (sender) sender.replaceTrack(screenTrack);
        }
        localStream.current = displayStream;
        if (localVideoRef.current)
          localVideoRef.current.srcObject = displayStream;
        setScreenShareActive(true);
      } catch (err) {}
    }
  };

  const startRecording = () => {
    if (!localStream.current) {
      console.error("No local stream to record");
      return;
    }

    console.log("[Recording] Starting local recording...");

    chunksRef.current = [];
    chunkIndexRef.current = 0;

    const options = { mimeType: "video/webm;codecs=vp9,opus" };
    if (!MediaRecorder.isTypeSupported(options.mimeType)) {
      console.warn("vp9 not supported, falling back to vp8");
      options.mimeType = "video/webm;codecs=vp8,opus";
    }
    if (!MediaRecorder.isTypeSupported(options.mimeType)) {
      options.mimeType = "video/webm";
    }

    try {
      mediaRecorder.current = new MediaRecorder(localStream.current, options);

      mediaRecorder.current.ondataavailable = (event) => {
        if (event.data.size > 0) {
          console.log(`[Recording] Chunk received: ${event.data.size} bytes`);
          chunksRef.current.push(event.data);

          // Upload chunk in background
          if (uploadWorker.current) {
            uploadWorker.current.postMessage({
              chunk: event.data,
              chunkIndex: chunkIndexRef.current++,
              roomId: roomId || "local",
              type: "video-main",
              apiEndpoint: API_URL,
            });
          }
        }
      };

      mediaRecorder.current.onstop = () => {
        console.log(
          "[Recording] Stopped. Finalizing blob from",
          chunksRef.current.length,
          "chunks"
        );

        if (chunksRef.current.length === 0) {
          alert("No data was recorded. Try speaking or sharing screen.");
          setIsRecording(false);
          return;
        }

        const blob = new Blob(chunksRef.current, { type: "video/webm" });
        const url = URL.createObjectURL(blob);
        setDownloadLink(url);

        console.log("[Recording] Download ready:", url);
        alert("Recording saved! Check download button.");
      };

      mediaRecorder.current.onerror = (e) => {
        console.error("[Recording] Error:", e);
      };

      mediaRecorder.current.start(3000);
      setIsRecording(true);
      console.log("[Recording] MediaRecorder started");
    } catch (err) {
      console.error("Failed to start MediaRecorder:", err);
      alert("Recording not supported in this browser");
    }
  };

  const stopRecording = () => {
    if (mediaRecorder.current && isRecording) {
      console.log("[Recording] Stopping...");
      mediaRecorder.current.stop();
      setIsRecording(false);
    }
  };

  // --- WebRTC Setup (Abbreviated) ---
  const setupPeerConnection = (stream) => {
    const pc = new RTCPeerConnection(servers);
    pc.onconnectionstatechange = () => setConnectionStatus(pc.connectionState);
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    pc.ontrack = (event) =>
      event.streams[0]
        .getTracks()
        .forEach((track) => remoteStream.current.addTrack(track));
    return pc;
  };

  const createRoom = async () => {
    const stream = await startWebcam();
    if (!stream) return;
    const pc = setupPeerConnection(stream);
    peerConnection.current = pc;
    const callDoc = doc(collection(db, "calls"));
    const offerCandidates = collection(callDoc, "offerCandidates");
    const answerCandidates = collection(callDoc, "answerCandidates");
    setRoomId(callDoc.id);
    pc.onicecandidate = (event) => {
      if (event.candidate) addDoc(offerCandidates, event.candidate.toJSON());
    };
    const offerDescription = await pc.createOffer();
    await pc.setLocalDescription(offerDescription);
    await setDoc(callDoc, {
      offer: { sdp: offerDescription.sdp, type: offerDescription.type },
    });
    onSnapshot(callDoc, (snapshot) => {
      const data = snapshot.data();
      if (!pc.currentRemoteDescription && data?.answer) {
        pc.setRemoteDescription(new RTCSessionDescription(data.answer));
      }
    });
    onSnapshot(answerCandidates, (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === "added")
          pc.addIceCandidate(new RTCIceCandidate(change.doc.data()));
      });
    });
    setMode("room");
  };

  const joinRoom = async () => {
    if (!joinId) return;
    const stream = await startWebcam();
    if (!stream) return;
    const pc = setupPeerConnection(stream);
    peerConnection.current = pc;
    const callDoc = doc(db, "calls", joinId);
    const offerCandidates = collection(callDoc, "offerCandidates");
    const answerCandidates = collection(callDoc, "answerCandidates");
    setRoomId(joinId);
    pc.onicecandidate = (event) => {
      if (event.candidate) addDoc(answerCandidates, event.candidate.toJSON());
    };
    const callSnapshot = await getDoc(callDoc);
    const callData = callSnapshot.data();
    if (!callData) return alert("Invalid Room");
    await pc.setRemoteDescription(new RTCSessionDescription(callData.offer));
    const answerDescription = await pc.createAnswer();
    await pc.setLocalDescription(answerDescription);
    await updateDoc(callDoc, {
      answer: { type: answerDescription.type, sdp: answerDescription.sdp },
    });
    onSnapshot(offerCandidates, (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === "added")
          pc.addIceCandidate(new RTCIceCandidate(change.doc.data()));
      });
    });
    setMode("room");
  };

  // --- Views ---

  if (mode === "home") {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-800 p-8 rounded-2xl shadow-2xl border border-slate-700">
          <h1 className="text-3xl font-bold text-center mb-8 bg-clip-text text-transparent bg-gradient-to-r from-indigo-400 to-cyan-400">
            Retina
          </h1>
          <button
            onClick={createRoom}
            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-4 px-6 rounded-xl mb-4 flex justify-center gap-2"
          >
            <Video size={20} /> New Session
          </button>
          <div className="flex gap-2">
            <input
              type="text"
              value={joinId}
              onChange={(e) => setJoinId(e.target.value)}
              placeholder="Enter Room ID"
              className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-4 text-white"
            />
            <button
              onClick={joinRoom}
              className="bg-slate-700 hover:bg-slate-600 text-white py-3 px-6 rounded-xl"
            >
              Join
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Phase 3: Summary Dashboard
  if (mode === "summary") {
    return (
      <div className="min-h-screen bg-slate-950 text-white p-8">
        <div className="max-w-4xl mx-auto">
          <div className="flex items-center justify-between mb-8">
            <h1 className="text-3xl font-bold flex items-center gap-3">
              <BrainCircuit className="text-indigo-400" size={32} />
              Meeting Recall
            </h1>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-slate-800 rounded-lg hover:bg-slate-700"
            >
              Exit
            </button>
          </div>

          {isGenerating ? (
            <div className="flex flex-col items-center justify-center h-64 bg-slate-900 rounded-2xl border border-slate-800">
              <div className="animate-spin h-12 w-12 border-4 border-indigo-500 border-t-transparent rounded-full mb-4"></div>
              <p className="text-indigo-300 animate-pulse">
                The Retina Agent is synthesizing the meeting...
              </p>
            </div>
          ) : summaryData ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-in slide-in-from-bottom-4">
              {/* Summary Card */}
              <div className="col-span-1 md:col-span-2 bg-slate-900 p-6 rounded-2xl border border-slate-800">
                <div className="flex justify-between items-start mb-4">
                  <div>
                    <h2 className="text-2xl font-bold text-white">
                      {summaryData.title}
                    </h2>
                    <span className="inline-block mt-2 px-3 py-1 bg-indigo-500/20 text-indigo-300 rounded-full text-sm">
                      Sentiment: {summaryData.sentiment}
                    </span>
                  </div>
                  <FileText className="text-slate-500" />
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {summaryData.summary}
                </p>
              </div>

              {/* Bugs Detected */}
              <div className="bg-slate-900 p-6 rounded-2xl border border-slate-800">
                <h3 className="text-xl font-semibold mb-4 flex items-center gap-2 text-red-400">
                  <Bug size={20} /> Bugs Detected
                </h3>
                <ul className="space-y-3">
                  {summaryData.bugs?.map((bug, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 text-sm text-slate-300"
                    >
                      <span className="mt-1.5 w-1.5 h-1.5 bg-red-500 rounded-full"></span>
                      {bug}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Action Items */}
              <div className="bg-slate-900 p-6 rounded-2xl border border-slate-800">
                <h3 className="text-xl font-semibold mb-4 flex items-center gap-2 text-green-400">
                  <CheckSquare size={20} /> Action Items
                </h3>
                <ul className="space-y-3">
                  {summaryData.action_items?.map((item, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 text-sm text-slate-300"
                    >
                      <input
                        type="checkbox"
                        className="mt-1 rounded bg-slate-800 border-slate-600 text-green-500"
                      />
                      {item}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Jira Draft */}
              <div className="col-span-1 md:col-span-2 bg-slate-800 p-6 rounded-2xl border border-slate-700/50">
                <h3 className="text-lg font-mono text-slate-400 mb-2">
                  GENERATED JIRA TICKET
                </h3>
                <div className="bg-black/30 p-4 rounded-xl font-mono text-sm text-green-400/90 whitespace-pre-wrap">
                  {summaryData.jira_draft}
                </div>
                <div className="mt-4 flex justify-end">
                  <button
                    onClick={() =>
                      navigator.clipboard.writeText(summaryData.jira_draft)
                    }
                    className="flex items-center gap-2 text-sm text-slate-400 hover:text-white"
                  >
                    <Copy size={14} /> Copy to Clipboard
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center text-red-400">
              Error loading summary data.
            </div>
          )}
        </div>
      </div>
    );
  }

  // --- Active Room View ---
  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <div className="h-16 border-b border-slate-800 flex items-center justify-between px-6 bg-slate-900/50 backdrop-blur-md sticky top-0 z-10 relative">
        {aiAnalysis && (
          <div className="absolute top-16 left-1/2 transform -translate-x-1/2 bg-indigo-900/90 border border-indigo-500 text-indigo-100 px-6 py-3 rounded-b-2xl shadow-2xl flex items-center gap-3 animate-in slide-in-from-top-2 z-50 max-w-2xl">
            <BrainCircuit size={20} className="text-indigo-400 shrink-0" />
            <span className="text-sm font-medium">{aiAnalysis}</span>
            <button
              onClick={() => setAiAnalysis("")}
              className="ml-2 text-indigo-400 hover:text-white"
            >
              ✕
            </button>
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="font-bold text-lg">Retina</span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-xs font-mono">
            {roomId}
          </span>
        </div>

        <div className="flex items-center gap-4">
          {isSpeaking && (
            <div className="flex items-center gap-2 text-green-400 text-xs font-mono">
              <MessageSquare size={12} />
              <span className="max-w-[150px] truncate">
                {liveTranscript || "Listening..."}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 p-6 flex gap-6 overflow-hidden relative">
        <div className="flex-1 bg-slate-900 rounded-3xl overflow-hidden relative border border-slate-800 shadow-2xl">
          {isSwapped ? (
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${
                screenShareActive ? "" : "transform -scale-x-100"
              }`}
            />
          ) : (
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="w-full h-full object-cover"
            />
          )}
        </div>

        <div
          onClick={() => setIsSwapped(!isSwapped)}
          className="absolute bottom-10 right-10 w-64 aspect-video bg-slate-800 rounded-2xl overflow-hidden shadow-2xl border-2 border-slate-700 z-20 cursor-pointer hover:scale-105 transition-transform duration-300"
        >
          {isSwapped ? (
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="w-full h-full object-cover"
            />
          ) : (
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${
                !videoActive ? "hidden" : ""
              } ${screenShareActive ? "" : "transform -scale-x-100"}`}
            />
          )}
        </div>
      </div>

      <div className="h-24 bg-slate-900 border-t border-slate-800 flex items-center justify-center gap-6 px-4">
        <button
          onClick={() => setMicActive(!micActive)}
          className={`p-4 rounded-full ${
            micActive ? "bg-slate-800" : "bg-red-500/20 text-red-500"
          }`}
        >
          {micActive ? <Mic /> : <MicOff />}
        </button>
        <button
          onClick={() => setVideoActive(!videoActive)}
          className={`p-4 rounded-full ${
            videoActive ? "bg-slate-800" : "bg-red-500/20 text-red-500"
          }`}
        >
          {videoActive ? <Video /> : <VideoOff />}
        </button>
        <button
          onClick={toggleScreenShare}
          className={`p-4 rounded-full ${
            screenShareActive
              ? "bg-green-500/20 text-green-500"
              : "bg-slate-800"
          }`}
        >
          {screenShareActive ? <MonitorOff /> : <MonitorUp />}
        </button>
        <div className="h-12 w-[1px] bg-slate-700 mx-2"></div>

        {/* Recording / End Meeting Logic */}
        {!isRecording ? (
          <button
            onClick={startRecording}
            className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-6 py-4 rounded-full font-semibold shadow-lg"
          >
            <Circle size={20} fill="currentColor" /> Record
          </button>
        ) : (
          <button
            onClick={stopRecording}
            className="flex items-center gap-2 bg-white text-red-600 hover:bg-slate-200 px-6 py-4 rounded-full font-semibold animate-pulse"
          >
            <Square size={20} fill="currentColor" /> Stop
          </button>
        )}
        {downloadLink && (
          <a
            href={downloadLink}
            download={`retina-recording-${roomId}-${new Date()
              .toISOString()
              .slice(0, 10)}.webm`}
            className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-6 py-4 rounded-full font-semibold"
          >
            <Download size={20} /> Download Recording
          </a>
        )}

        <div className="h-12 w-[1px] bg-slate-700 mx-2"></div>

        {/* End Meeting Button (Triggers Agent) */}
        <button
          onClick={endMeetingAndSummarize}
          className="p-4 rounded-full bg-slate-800 hover:bg-indigo-900/50 text-indigo-400 hover:text-indigo-200 transition-all"
          title="End & Summarize"
        >
          <BrainCircuit size={24} />
        </button>

        <button
          onClick={() => window.location.reload()}
          className="p-4 rounded-full bg-slate-800 hover:bg-red-900/50 text-red-500"
        >
          <PhoneOff size={24} />
        </button>
      </div>
    </div>
  );
}
