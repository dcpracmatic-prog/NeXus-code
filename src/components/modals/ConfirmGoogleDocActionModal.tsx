import React from "react";
import { AlertTriangle } from "lucide-react";

interface ConfirmGoogleDocActionModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  targetName: string;
  confirmLabel: string;
  isDestructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmGoogleDocActionModal: React.FC<ConfirmGoogleDocActionModalProps> = ({
  isOpen,
  title,
  description,
  targetName,
  confirmLabel,
  isDestructive = false,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-gdoc-modal-title"
    >
      <div className="max-w-md w-full bg-zinc-950 border border-zinc-800 rounded-lg overflow-hidden shadow-xl">
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center gap-2.5 bg-zinc-900/60">
          <AlertTriangle
            className={`w-4 h-4 shrink-0 ${isDestructive ? "text-red-400" : "text-amber-400"}`}
          />
          <h2 id="confirm-gdoc-modal-title" className="text-sm font-semibold text-zinc-100">
            {title}
          </h2>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <p className="text-zinc-300 leading-relaxed">{description}</p>
          <div className="px-3 py-2 rounded-md border border-zinc-800 bg-zinc-900/50 font-mono text-zinc-200 truncate">
            {targetName}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-900/40 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-3.5 py-1.5 rounded-md border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800 transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors disabled:opacity-50 ${
              isDestructive
                ? "bg-red-500 hover:bg-red-400 text-zinc-950"
                : "bg-amber-400 hover:bg-amber-300 text-zinc-950"
            }`}
          >
            {busy ? "Procesando..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
