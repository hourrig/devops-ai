import { cx } from "./cx";

export type Provider = "aws" | "huggingface" | "azure" | "gcp" | "e2e";

export const PROVIDER_NAMES: Record<Provider, string> = {
  aws: "Amazon Web Services",
  huggingface: "Hugging Face",
  azure: "Microsoft Azure",
  gcp: "Google Cloud",
  e2e: "E2E Networks",
};

function Glyph({ provider }: { provider: Provider }) {
  switch (provider) {
    case "aws":
      return (
        <>
          <path d="M6.5 14.5c3.2 2.1 7.8 2.1 11 0" stroke="#FF9900" strokeWidth="2" strokeLinecap="round" />
          <text x="4" y="11" fill="#0B0B0C" fontFamily="sans-serif" fontSize="7" fontWeight="700">AWS</text>
        </>
      );
    case "huggingface":
      return (
        <>
          <circle cx="12" cy="12" r="9" fill="#FFD21E" />
          <text x="7" y="15" fill="#0B0B0C" fontFamily="sans-serif" fontSize="8" fontWeight="700">HF</text>
        </>
      );
    case "azure":
      return (
        <>
          <path d="M13.5 4L6 18h4.5l3-6.5L16.5 18H20L13.5 4Z" fill="#0078D4" />
          <path d="M4 18h7.5l-2-3.5L4 18Z" fill="#50E6FF" />
        </>
      );
    case "gcp":
      return (
        <>
          <path d="M16.5 16H8a4 4 0 0 1-.4-7.98A5 5 0 0 1 17.3 9.5a3.25 3.25 0 0 1-.8 6.5Z" stroke="#4285F4" strokeWidth="2" strokeLinejoin="round" />
          <circle cx="12" cy="12" r="1.5" fill="#EA4335" />
        </>
      );
    case "e2e":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" stroke="#0B0B0C" strokeWidth="1.8" />
          <text x="5.2" y="14.5" fill="#D84200" fontFamily="sans-serif" fontSize="7.5" fontWeight="700">E2E</text>
        </>
      );
  }
}

export function ProviderLogo({
  provider,
  size = "md",
}: {
  provider: Provider;
  size?: "md" | "lg";
}) {
  return (
    <span
      title={PROVIDER_NAMES[provider]}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded border border-light-outline-variant bg-light-surface-container-low",
        size === "lg" ? "h-9 w-9" : "h-7 w-7",
      )}
    >
      <svg viewBox="0 0 24 24" className={size === "lg" ? "h-5 w-5" : "h-4 w-4"} fill="none" aria-hidden>
        <Glyph provider={provider} />
      </svg>
    </span>
  );
}
