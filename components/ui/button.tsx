import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import type { ComponentProps } from "react";

// Local shadcn/Base UI button with Santa's colors and touch targets.
export function Button({ className, ...props }: ComponentProps<typeof ButtonPrimitive>) {
  return <ButtonPrimitive className={twMerge(clsx("min-h-12 cursor-pointer rounded-2xl px-4 py-2.5 font-semibold disabled:cursor-not-allowed disabled:opacity-45", className))} {...props} />;
}
