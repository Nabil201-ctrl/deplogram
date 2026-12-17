import type { UtilityId } from "@/features/utilities/utilities"

// Each tool has a small pixel glyph, drawn on the same 15 × 9 matrix.
const patterns: Record<UtilityId, string[]> = {
  json: [
    "  ###     ###  ",
    " ##         ## ",
    " ##         ## ",
    " ##         ## ",
    "##   # # #   ##",
    " ##         ## ",
    " ##         ## ",
    " ##         ## ",
    "  ###     ###  ",
  ],
  jwt: [
    "    #######",
    "  ###     ###",
    "  ##       ##",
    "  ##  ###  ##",
    "  ##  ###  ##",
    "   ##  #  ##",
    "    ## # ##",
    "     #####",
    "       #",
  ],
  base64: [
    "",
    " ###   ##  ### ",
    "## ## ### ## ##",
    "## ##  ## ## ##",
    "## ##  ## ## ##",
    "## ##  ## ## ##",
    "## ##  ## ## ##",
    " ###  #### ### ",
    "",
  ],
  regex: [
    "         #",
    "      #  #  #",
    "       # # #",
    "     #########",
    "       # # #",
    "      #  #  #",
    "  ##     #",
    "  ##",
    "",
  ],
  cron: [
    "     #####",
    "    #     #",
    "   #   #   #",
    "   #   #   #",
    "   #   ### #",
    "   #       #",
    "   #       #",
    "    #     #",
    "     #####",
  ],
  webhooks: [
    "      ###",
    "     #   #",
    "     #   #",
    "      # #",
    "     #   #",
    "  ###     ###",
    " #   #   #   #",
    " #   #####   #",
    "  ###     ###",
  ],
}

export function ToolGlyph({ id }: { id: UtilityId }) {
  return (
    <svg viewBox="0 0 90 54" aria-hidden className="h-12 text-brand-ink" fill="currentColor">
      {patterns[id].map((row, y) =>
        [...row].map((cell, x) => cell === "#" && (
          <rect
            key={y * 15 + x}
            x={x * 6 + 0.5}
            y={y * 6 + 0.5}
            width="5"
            height="5"
            rx="0.7"
            className="motion-safe:group-hover:animate-pulse"
            style={{ animationDelay: `-${(x + y) * 85}ms` }}
          />
        ))
      )}
    </svg>
  )
}
