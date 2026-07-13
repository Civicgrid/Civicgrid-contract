// Spinner
export function Spinner({ size = 20 }: { size?: number }) {
  return (
    <svg
      className="animate-spin text-brand-400"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-label="Loading"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
      />
    </svg>
  );
}

// Status message banner
type StatusVariant = "success" | "error" | "info";

export function StatusMessage({
  variant,
  message,
}: {
  variant: StatusVariant;
  message: string;
}) {
  const styles: Record<StatusVariant, string> = {
    success: "bg-emerald-900/40 border-emerald-700 text-emerald-300",
    error: "bg-red-900/40 border-red-700 text-red-300",
    info: "bg-brand-900/40 border-brand-700 text-brand-300",
  };
  return (
    <div
      role="status"
      className={`border rounded-xl px-4 py-3 text-sm font-medium ${styles[variant]}`}
    >
      {message}
    </div>
  );
}
