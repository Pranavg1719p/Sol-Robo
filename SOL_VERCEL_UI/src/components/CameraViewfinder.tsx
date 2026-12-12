import React, { useEffect, useRef, useState } from 'react';
import { Camera, X, RefreshCw, Eye } from 'lucide-react';
import { acquireCameraStream, releaseCameraStream, attachStreamToVideo } from '../utils/cameraManager';
import { speechRecognizer, voiceController } from '../utils/speech';

interface CameraViewfinderProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptureImage: (base64Image: string) => void;
  isAnalyzing?: boolean;
}

export const CameraViewfinder: React.FC<CameraViewfinderProps> = ({
  isOpen,
  onClose,
  onCaptureImage,
  isAnalyzing = false,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [autoCaptured, setAutoCaptured] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      setAutoCaptured(false);
      return;
    }

    void startCamera();

    return () => {
      stopCamera();
    };
  }, [isOpen, facingMode]);

  // Hands-free voice controls inside Camera Viewfinder
  useEffect(() => {
    if (!isOpen || !speechRecognizer.isSupported()) return;
    speechRecognizer.setWakeWordActive(false);
    speechRecognizer.setCallbacks((transcript, isFinal) => {
      if (!isFinal) return;
      const lower = transcript.toLowerCase();
      if (
        lower.includes('close') ||
        lower.includes('band karo') ||
        lower.includes('wapas') ||
        lower.includes('back') ||
        lower.includes('exit')
      ) {
        voiceController.speak('Camera band kar raha hoon.');
        onClose();
      } else if (
        lower.includes('capture') ||
        lower.includes('snap') ||
        lower.includes('photo') ||
        lower.includes('click') ||
        lower.includes('dekh') ||
        lower.includes('batao')
      ) {
        captureFrame();
      } else if (lower.includes('switch') || lower.includes('flip') || lower.includes('palto')) {
        switchCamera();
      }
    });
    speechRecognizer.start(true);
    return () => {
      speechRecognizer.stop();
    };
  }, [isOpen]);

  const startCamera = async () => {
    setCameraError(null);
    stopCamera();

    try {
      const stream = await acquireCameraStream({
        facingMode,
        width: 1280,
        height: 720,
      });
      streamRef.current = stream;
      attachStreamToVideo(videoRef.current, stream);

      setTimeout(() => {
        if (isOpen && !autoCaptured) {
          captureFrame();
          setAutoCaptured(true);
        }
      }, 1500);
    } catch (err: any) {
      setCameraError(
        err?.name === 'NotAllowedError'
          ? 'Camera permission denied. Enable camera access in iOS Settings -> Safari.'
          : err?.message || 'Could not access camera.'
      );
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      releaseCameraStream(streamRef.current);
      streamRef.current = null;
    }
  };

  const captureFrame = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    onCaptureImage(dataUrl);
  };

  const switchCamera = () => {
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-3 animate-fade-in safe-left safe-right safe-top safe-bottom">
      <div className="relative w-full max-w-2xl h-[92vh] max-h-[380px] bg-neutral-950 rounded-2xl border border-white/20 overflow-hidden flex flex-col justify-between shadow-2xl">
        {/* Top HUD Bar */}
        <div className="relative z-10 flex items-center justify-between px-4 py-2.5 bg-gradient-to-b from-black/80 to-transparent">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-white glow-silver animate-ping" />
            <span className="text-xs font-semibold tracking-wider uppercase text-neutral-200 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" />
              SOL Vision Scan
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={switchCamera}
              className="p-1.5 rounded-full bg-black/60 hover:bg-neutral-800 text-neutral-300 hover:text-white transition-all cursor-pointer"
              title="Switch camera"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-full bg-black/60 hover:bg-neutral-800 text-neutral-300 hover:text-white transition-all cursor-pointer"
              title="Close camera"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Video feed & Scanner HUD */}
        <div className="relative flex-1 w-full h-full flex items-center justify-center overflow-hidden bg-black">
          {cameraError ? (
            <div className="text-center p-6 space-y-3">
              <Camera className="w-10 h-10 text-neutral-500 mx-auto" />
              <p className="text-xs text-neutral-300 max-w-xs">{cameraError}</p>
              <button
                onClick={() => void startCamera()}
                className="px-4 py-1.5 rounded-lg text-xs bg-neutral-800 hover:bg-neutral-700 text-white transition-all cursor-pointer"
              >
                Retry Camera
              </button>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
              />

              {/* HUD Reticle Corners */}
              <div className="absolute inset-8 pointer-events-none">
                <div className="absolute top-0 left-0 w-8 h-8 border-t-2 border-l-2 border-white glow-svg-silver" />
                <div className="absolute top-0 right-0 w-8 h-8 border-t-2 border-r-2 border-white glow-svg-silver" />
                <div className="absolute bottom-0 left-0 w-8 h-8 border-b-2 border-l-2 border-white glow-svg-silver" />
                <div className="absolute bottom-0 right-0 w-8 h-8 border-b-2 border-r-2 border-white glow-svg-silver" />

                <div className="w-full h-0.5 bg-gradient-to-r from-transparent via-white to-transparent glow-silver opacity-80 animate-bounce absolute top-1/2 -translate-y-1/2" />
              </div>

              {isAnalyzing && (
                <div className="absolute inset-0 bg-black/60 backdrop-blur-xs flex flex-col items-center justify-center space-y-2 z-20">
                  <div className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin glow-silver" />
                  <p className="text-xs font-medium text-white tracking-wider glow-text-silver">
                    SOL is analyzing what you&apos;re showing…
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Bottom Control Bar */}
        <div className="relative z-10 flex items-center justify-between px-5 py-2.5 bg-gradient-to-t from-black/90 to-transparent">
          <span className="text-[11px] text-neutral-400">
            {isAnalyzing ? 'Processing image...' : 'Say "Snap" or "Band karo"'}
          </span>

          <button
            onClick={captureFrame}
            disabled={isAnalyzing}
            className="flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold bg-white text-black hover:bg-neutral-200 active:scale-95 transition-all shadow-lg glow-silver disabled:opacity-50 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Snap &amp; Ask SOL</span>
          </button>
        </div>
      </div>
    </div>
  );
};
