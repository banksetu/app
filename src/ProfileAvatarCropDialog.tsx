import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AvatarCropRect } from "./core/profileAvatar";

type Props = {
  file: File;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (crop: AvatarCropRect) => void;
};

const FRAME_SIZE = 240;

export default function ProfileAvatarCropDialog({ file, busy = false, onCancel, onConfirm }: Props) {
  const [imageUrl, setImageUrl] = useState("");
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setImageUrl(url);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const baseScale = natural ? Math.max(FRAME_SIZE / natural.w, FRAME_SIZE / natural.h) : 1;
  const displayScale = baseScale * zoom;
  const displayW = natural ? natural.w * displayScale : FRAME_SIZE;
  const displayH = natural ? natural.h * displayScale : FRAME_SIZE;
  const maxOffsetX = Math.max(0, (displayW - FRAME_SIZE) / 2);
  const maxOffsetY = Math.max(0, (displayH - FRAME_SIZE) / 2);

  const clampPan = (x: number, y: number) => ({
    x: Math.max(-maxOffsetX, Math.min(maxOffsetX, x)),
    y: Math.max(-maxOffsetY, Math.min(maxOffsetY, y)),
  });

  const handleConfirm = () => {
    if (!natural) return;
    const clamped = clampPan(pan.x, pan.y);
    const cropSize = FRAME_SIZE / displayScale;
    const leftInDisplay = (displayW - FRAME_SIZE) / 2 - clamped.x;
    const topInDisplay = (displayH - FRAME_SIZE) / 2 - clamped.y;
    onConfirm({
      x: leftInDisplay / displayScale,
      y: topInDisplay / displayScale,
      size: cropSize,
    });
  };

  return createPortal(
    <div
      className="banksetu-glass-modal-overlay"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 3500,
        display: "grid",
        placeItems: "center",
        padding: 16,
        background: "rgba(3, 12, 22, 0.78)",
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Crop Profile Photo"
        style={{
          width: "min(360px, 94vw)",
          padding: 18,
          borderRadius: 16,
          background: "#0b2630",
          border: "1px solid rgba(99, 226, 196, 0.45)",
          color: "#eef7f7",
          boxShadow: "0 20px 44px rgba(0,0,0,0.45)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <strong style={{ fontSize: 15 }}>Crop Profile Photo</strong>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            style={{ background: "none", border: 0, color: "#c4d8dc", fontSize: 20, cursor: "pointer" }}
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <p style={{ margin: "0 0 12px", fontSize: 12, color: "#b8c9cd" }}>
          फोटो को ड्रैग करके सेट करें और ज़ूम एडजस्ट करें (10 KB में सेव होगा)।
        </p>

        <div
          style={{
            width: FRAME_SIZE,
            height: FRAME_SIZE,
            margin: "0 auto",
            position: "relative",
            overflow: "hidden",
            borderRadius: 14,
            background: "#06151c",
            border: "2px solid rgba(99, 226, 196, 0.6)",
            touchAction: "none",
            cursor: "grab",
            userSelect: "none",
          }}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            dragRef.current = { startX: e.clientX, startY: e.clientY, baseX: pan.x, baseY: pan.y };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current) return;
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            setPan(clampPan(dragRef.current.baseX + dx, dragRef.current.baseY + dy));
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        >
          {imageUrl && (
            <img
              src={imageUrl}
              alt="Crop preview"
              draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget;
                setNatural({ w: img.naturalWidth, h: img.naturalHeight });
              }}
              style={{
                position: "absolute",
                left: "50%",
                top: "50%",
                width: displayW,
                height: displayH,
                transform: `translate(calc(-50% + ${clampPan(pan.x, pan.y).x}px), calc(-50% + ${clampPan(pan.x, pan.y).y}px))`,
                pointerEvents: "none",
                maxWidth: "none",
              }}
            />
          )}
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: "50%",
              boxShadow: "0 0 0 999px rgba(3, 12, 22, 0.45)",
              border: "2px dashed rgba(99, 226, 196, 0.85)",
              pointerEvents: "none",
            }}
          />
        </div>

        <label style={{ display: "grid", gap: 6, marginTop: 14, fontSize: 12 }}>
          <span>Zoom ({zoom.toFixed(1)}x)</span>
          <input
            type="range"
            min={1}
            max={3}
            step={0.05}
            value={zoom}
            disabled={busy}
            onChange={(e) => {
              const nextZoom = Number(e.target.value);
              setZoom(nextZoom);
            }}
          />
        </label>

        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 16 }}>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            style={{
              padding: "9px 14px",
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.28)",
              background: "transparent",
              color: "#eef7f7",
              cursor: "pointer",
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !natural}
            onClick={handleConfirm}
            style={{
              padding: "9px 16px",
              borderRadius: 8,
              border: 0,
              background: "#63e2c4",
              color: "#06242a",
              fontWeight: 800,
              cursor: "pointer",
            }}
          >
            {busy ? "Saving…" : "Crop & Save"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
