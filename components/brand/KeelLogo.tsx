// Keel logo: a sailboat in profile, its keel and ballast bulb below the waterline. Drawn inline so it uses the
// theme's brand colours. The same shapes are in app/icon.svg (browser tab) and public/assets/images/keel-logo-*.svg (README).
export function KeelMark({ size = 28 }: { size?: number }) {
    return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
            <path d="M16 2.5v9.5h9.5z" fill="var(--brand)" />
            <path d="M14.4 5.5v6.5H8.6z" fill="var(--brand)" fillOpacity={0.55} />
            <path d="M3 13.6h26.5l-3.6 5H8.2c-2.4 0-4.3-1.9-5.2-5z" fill="var(--brand)" />
            <path d="M15 18.6h4.8l-1.6 5.9h-2.1z" fill="var(--brand-strong)" />
            <path d="M12.6 25.9c0-.9 1-1.5 2.3-1.5h4.4c1.4 0 2.7.7 2.7 1.5s-1.3 1.5-2.7 1.5h-4.4c-1.3 0-2.3-.6-2.3-1.5z" fill="var(--brand-strong)" />
        </svg>
    );
}

export function KeelLogo({ size = 28, className = '' }: { size?: number; className?: string }) {
    return (
        <span className={`inline-flex items-center gap-2 font-semibold tracking-tight text-[var(--text)] ${className}`} aria-label="Keel">
            <KeelMark size={size} />
            <span style={{ fontSize: Math.round(size * 0.8) }} aria-hidden="true">Keel</span>
        </span>
    );
}
