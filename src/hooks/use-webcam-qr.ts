"use client";

import { useEffect, useRef, useState, useCallback } from "react";

interface UseWebcamOptions {
  onScan?: (decodedText: string) => void;
  scanIntervalMs?: number;
  facingMode?: "user" | "environment";
}

/**
 * 📷 GYMFLOW — Leak-Free Webcam & Scanner Hook
 * Uses a single reusable BarcodeDetector instance with an html5-qrcode fallback
 * for browsers without BarcodeDetector (Safari/iOS/Firefox), plus stable callback refs
 * so state updates in callers never restart the camera stream.
 */
export function useWebcamQR({
  onScan,
  scanIntervalMs = 250,
  facingMode = "environment",
}: UseWebcamOptions = {}) {
  const [isActive, setIsActive] = useState(false);
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const lastScanTimeRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const isDetectingRef = useRef<boolean>(false);
  const detectorRef = useRef<any>(null);
  const fallbackScannerRef = useRef<any>(null);
  const onScanRef = useRef(onScan);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  // Stop and clean up all media tracks and animation frames
  const stopStream = useCallback(() => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore errors during track shutdown
        }
      });
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    isDetectingRef.current = false;

    if (isMountedRef.current) {
      setIsActive(false);
    }
  }, []);

  // Start the video stream safely
  const startStream = useCallback(async () => {
    stopStream();
    setError(null);

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Camera not supported on this device or browser context.");
      setHasPermission(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      if (!isMountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      setHasPermission(true);
      setIsActive(true);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute("playsinline", "true");
        await videoRef.current.play();
      }

      if (!canvasRef.current && typeof document !== "undefined") {
        canvasRef.current = document.createElement("canvas");
      }

      // Initialize BarcodeDetector once if supported
      if (!detectorRef.current && typeof window !== "undefined" && "BarcodeDetector" in window) {
        try {
          detectorRef.current = new (window as any).BarcodeDetector({
            formats: ["qr_code"],
          });
        } catch {
          detectorRef.current = null;
        }
      }

      // Scanning loop
      const scanLoop = (timestamp: number) => {
        if (!isMountedRef.current || !streamRef.current) return;

        if (timestamp - lastScanTimeRef.current >= scanIntervalMs && !isDetectingRef.current) {
          lastScanTimeRef.current = timestamp;

          const video = videoRef.current;
          const canvas = canvasRef.current;

          if (video && canvas && video.readyState >= video.HAVE_CURRENT_DATA) {
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx && video.videoWidth > 0 && video.videoHeight > 0) {
              if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
              }
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

              if (detectorRef.current) {
                isDetectingRef.current = true;
                detectorRef.current
                  .detect(canvas)
                  .then((barcodes: any[]) => {
                    if (barcodes && barcodes.length > 0 && onScanRef.current) {
                      onScanRef.current(barcodes[0].rawValue);
                    }
                  })
                  .catch(() => {
                    // Ignored scanning frame error
                  })
                  .finally(() => {
                    isDetectingRef.current = false;
                  });
              } else {
                // Fallback for Safari/iOS/Firefox using html5-qrcode
                isDetectingRef.current = true;
                canvas.toBlob(
                  async (blob) => {
                    try {
                      if (!blob || !isMountedRef.current) return;
                      if (!fallbackScannerRef.current) {
                        const { Html5Qrcode } = await import("html5-qrcode");
                        let container = document.getElementById("__qr_fallback_reader");
                        if (!container) {
                          container = document.createElement("div");
                          container.id = "__qr_fallback_reader";
                          container.style.display = "none";
                          document.body.appendChild(container);
                        }
                        fallbackScannerRef.current = new Html5Qrcode("__qr_fallback_reader");
                      }
                      const file = new File([blob], "frame.jpg", { type: "image/jpeg" });
                      const decoded = await fallbackScannerRef.current.scanFile(file, false);
                      if (decoded && onScanRef.current) {
                        onScanRef.current(decoded);
                      }
                    } catch {
                      // No QR code found in this frame
                    } finally {
                      isDetectingRef.current = false;
                    }
                  },
                  "image/jpeg",
                  0.7,
                );
              }
            }
          }
        }

        animationFrameRef.current = requestAnimationFrame(scanLoop);
      };

      animationFrameRef.current = requestAnimationFrame(scanLoop);
    } catch (err: unknown) {
      if (!isMountedRef.current) return;
      const errMsg = err instanceof Error ? err.message : "Failed to access camera";
      setError(errMsg);
      setHasPermission(false);
      stopStream();
    }
  }, [facingMode, scanIntervalMs, stopStream]);

  // Teardown lifecycle listener
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopStream();
      canvasRef.current = null;
      detectorRef.current = null;
    };
  }, [stopStream]);

  return {
    videoRef,
    isActive,
    hasPermission,
    error,
    startStream,
    stopStream,
  };
}
