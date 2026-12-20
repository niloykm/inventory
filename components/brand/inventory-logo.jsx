import React from "react";

export function InventoryMark({
  size = 28,
  className = "",
  decorative = true,
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={decorative ? true : undefined}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Niloy Inventory"}
      className={`shrink-0 ${className}`.trim()}
    >
      <path
        d="M16 2.5 L20.6 4.8 L13.4 8.4 L17.2 10.3 L24.4 6.7 L27.8 8.4 L16 14.3 L4.2 8.4 Z"
        className="fill-emerald-600 dark:fill-emerald-500"
      />
      <path
        d="M3.5 10.2 L14.9 15.9 V29.2 L3.5 23.5 Z"
        className="fill-zinc-900 dark:fill-zinc-50"
      />
      <path
        d="M17.1 15.9 L28.5 10.2 V15.8 L17.1 21.5 Z"
        className="fill-zinc-600 dark:fill-zinc-400"
      />
      <path
        d="M17.1 23.6 L28.5 17.9 V23.5 L17.1 29.2 Z"
        className="fill-zinc-600 dark:fill-zinc-400"
      />
    </svg>
  );
}

export function InventoryLogo({
  size = 28,
  showWordmark = true,
  className = "",
}) {
  if (!showWordmark) {
    return <InventoryMark size={size} className={className} decorative={false} />;
  }

  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`.trim()}>
      <InventoryMark size={size} decorative />
      <span className="text-xs font-bold tracking-tight text-zinc-900 dark:text-zinc-100 uppercase leading-none">
        Niloy Inventory
      </span>
    </span>
  );
}

export default InventoryLogo;
