import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  declare props: Readonly<{ children: React.ReactNode }>;
  declare state: ErrorBoundaryState;
  declare setState: (state: Partial<ErrorBoundaryState>) => void;

  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || "Error inesperado en la interfaz.",
    };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let parsedContext: any = null;
    try {
      parsedContext = JSON.parse(this.state.errorMessage);
    } catch {
      parsedContext = null;
    }

    const isQuotaExceeded =
      typeof this.state.errorMessage === "string" &&
      this.state.errorMessage.includes("Quota exceeded");

    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
        <div className="max-w-lg w-full border border-red-900/60 bg-zinc-900/60 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-red-400">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h1 className="text-base font-semibold">
              {isQuotaExceeded
                ? "Cuota diaria de Firestore alcanzada"
                : "Error de permisos o estado en NEXUS"}
            </h1>
          </div>

          <p className="text-xs text-zinc-300 leading-relaxed">
            {isQuotaExceeded
              ? "El proyecto alcanzó la cuota gratuita diaria de lectura/escritura en Firestore (se restablece a medianoche hora del Pacífico)."
              : parsedContext?.error || this.state.errorMessage}
          </p>

          {parsedContext && (
            <pre className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-[11px] font-mono text-zinc-400 overflow-x-auto max-h-44">
              {JSON.stringify(parsedContext, null, 2)}
            </pre>
          )}

          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: "" })}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reintentar vista</span>
          </button>
        </div>
      </div>
    );
  }
}
