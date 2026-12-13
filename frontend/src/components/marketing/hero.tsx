import { DeploymentGrid } from "@/components/marketing/deployment-grid"
import { EmberShader } from "@/components/marketing/ember-shader"
import { Container } from "@/components/shared/container"
import { VoxelField } from "./voxel-field"
import styles from "./marketing-design.module.css"

export function Hero({ headline }: { headline: string }) {
  return (
    <section data-hero aria-labelledby="home-headline" className="relative isolate overflow-hidden bg-background border-b border-border/60">
      <EmberShader speed={0.82} fade="none" className={styles.ember} />
      <DeploymentGrid variant="hero" />
      <VoxelField variant="wave" />
      <Container className={styles.heroContent}>
        <h1 id="home-headline" className={styles.heroTitle}>{headline}</h1>
        <div className={styles.partners}>
          <p className="mb-3 text-sm text-muted-foreground">TRUSTED BY</p>
          <ul className={styles.logos}>
            <li><span role="img" aria-label="Buildbo" className={styles.buildbo} /></li>
            <li><span role="img" aria-label="MEMBO" className={styles.membo} /></li>
            <li><span role="img" aria-label="Nexia" className={styles.nexia} /></li>
          </ul>
        </div>
      </Container>
    </section>
  )
}
