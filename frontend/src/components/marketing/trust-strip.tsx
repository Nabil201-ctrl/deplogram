import { homeCopy } from "@/content/home"
import { Container } from "@/components/shared/container"
import { VoxelField } from "./voxel-field"
import styles from "./marketing-design.module.css"

export function TrustStrip() {
  const { title, accent, description } = homeCopy.trust

  return (
    <section aria-labelledby="platform-promise">
      <Container>
        <div className={styles.story}>
          <div className={styles.mark} aria-hidden="true">
            <VoxelField variant="logo" />
          </div>
          <div className={styles.message}>
            <h2 id="platform-promise" className="font-heading">
              {title} <span className="block text-brand-ink">{accent}</span>
            </h2>
            <p className="mt-5 max-w-md text-base leading-relaxed text-muted-foreground lg:text-lg">
              {description}
            </p>
          </div>
        </div>
      </Container>
    </section>
  )
}
