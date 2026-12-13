import styles from "./marketing-design.module.css"

export function DeploymentGrid({ variant }: { variant: "hero" | "header" | "margins" }) {
  return (
    <div aria-hidden="true" className={styles.grid} data-grid={variant}>
      <div className={styles.track}>
        {variant === "hero" && (
          <svg viewBox="0 0 112 112" fill="currentColor" className={styles.pixels}>
            {[0, 1, 2].map(i => (
              <path key={i} transform={`translate(${29 + i * 16} 37)`} style={{ animationDelay: `${i * .22}s` }}
                d="M0 0h6v6H0zM8 8h6v6H8zM16 16h6v6h-6zM8 24h6v6H8zM0 32h6v6H0z" />
            ))}
          </svg>
        )}
      </div>
    </div>
  )
}
