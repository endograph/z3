import { distribution } from "@t3tools/shared/distribution";
import type { SVGProps } from "react";

import { T3_WORDMARK_PATH } from "./t3WordmarkPath";
import { Z3Mark } from "./Z3Mark";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  if (distribution) {
    return (
      <Z3Mark
        small
        className={props.className}
        alt={props["aria-hidden"] ? "" : distribution.name}
      />
    );
  }
  return (
    <svg {...props} viewBox="15.5309 37 94.3941 56.96" xmlns="http://www.w3.org/2000/svg">
      <path d={T3_WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
