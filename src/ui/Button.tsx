import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "dark" | "danger" | "outline" | "ghost" | "danger-outline";
type Size = "sm" | "md" | "lg";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-signal-orange text-on-signal hover:bg-light-primary hover:text-light-on-primary",
  dark: "bg-terminal-bg text-terminal-ink hover:opacity-90",
  danger: "bg-error text-on-error hover:opacity-90",
  outline:
    "bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container",
  "danger-outline":
    "bg-light-surface-container-lowest border border-error text-error hover:bg-error-container",
  ghost: "text-light-on-surface-variant hover:text-light-on-surface",
};

const SIZES: Record<Size, string> = {
  sm: "px-gutter-sm py-gutter-xs text-label-md",
  md: "px-gutter-md py-gutter-xs text-label-lg",
  lg: "px-gutter-xl py-gutter-sm text-label-lg",
};

export function Button({
  variant = "outline",
  size = "md",
  pill = true,
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: Size;
  pill?: boolean;
}) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex items-center justify-center gap-gutter-xs font-medium transition-colors duration-100",
        "cursor-pointer disabled:cursor-not-allowed disabled:opacity-50",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-on-surface",
        pill ? "rounded-full" : "rounded",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    />
  );
}
