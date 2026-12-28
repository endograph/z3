import { distribution } from "@t3tools/shared/distribution";
import type { SVGProps } from "react";

import { T3_WORDMARK_PATH } from "./t3WordmarkPath";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  if (distribution) {
    return (
      <svg {...props} viewBox="0 0 24 16" xmlns="http://www.w3.org/2000/svg">
        <text x="12" y="14" textAnchor="middle" fontSize="18" fontWeight="800" fill="currentColor">
          {distribution.name}
        </text>
      </svg>
    );
  }
  return (
    <svg {...props} viewBox="15.5309 37 94.3941 56.96" xmlns="http://www.w3.org/2000/svg">
      <path d={T3_WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
