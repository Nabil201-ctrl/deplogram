const FRAME_START = '\x1e';
const FRAME_END = '\x1f';

const sampleRun = String.raw`
marker=$1
launch=$2
if ! command -v setsid >/dev/null || ! command -v awk >/dev/null || ! command -v getconf >/dev/null ||
   ! read -r previous_at _ < /proc/uptime ||
   ! ticks=$(getconf CLK_TCK) || ! page_size=$(getconf PAGESIZE) ||
   ! metrics_dir=$(mktemp -d); then
  exec bash -c "$launch"
fi

set +m
run_pid=
cleanup() {
  if [ -n "$run_pid" ]; then kill -TERM -- "-$run_pid" 2>/dev/null || true; fi
  rm -rf -- "$metrics_dir"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 141' PIPE

if [ -x /usr/bin/time ]; then
  setsid /usr/bin/time -q -o "$metrics_dir/time" -f '%U %S %e %M' bash -c "$launch" &
else
  setsid bash -c "$launch" &
fi
run_pid=$!

# Read cumulative CPU ticks and resident pages for the workload and its descendants.
snapshot() {
  LC_ALL=C awk -v root="$run_pid" '
    function collect(pid, child) {
      total_ticks += cpu[pid]
      total_pages += rss[pid]
      for (child = first_child[pid]; child; child = next_sibling[child]) collect(child)
    }
    BEGIN {
      getline uptime < "/proc/uptime"
      split(uptime, clock, " ")
      for (i = 1; i < ARGC; i++) {
        file = ARGV[i]
        read_ok = (getline stat < file)
        close(file)
        if (read_ok != 1) continue
        pid = substr(stat, 1, index(stat, " ") - 1)
        sub(/^.*\) /, "", stat)
        if (split(stat, fields, " ") < 22) continue
        if (pid == root && fields[1] == "Z") exit
        parent = fields[2]
        next_sibling[pid] = first_child[parent]
        first_child[parent] = pid
        cpu[pid] = fields[12] + fields[13] + fields[14] + fields[15]
        rss[pid] = fields[22] > 0 ? fields[22] : 0
      }
      if (root in cpu) {
        collect(root)
        printf "%s %.0f %.0f\n", clock[1], total_ticks, total_pages
      }
      exit
    }
  ' /proc/[0-9]*/stat
}

sequence=0
emit() {
  sequence=$((sequence + 1))
  printf '\036%s %s %s\037\n' "$marker" "$sequence" "$1" >&2
}

previous_ticks=0
# Start quickly so short runs can provide a live reading when possible.
sleep 0.15
while kill -0 "$run_pid" 2>/dev/null; do
  reading=$(snapshot)
  [ -n "$reading" ] || break
  read -r at total_ticks total_pages <<< "$reading"
  sample=$(LC_ALL=C awk -v at="$at" -v before="$previous_at" -v total="$total_ticks" \
    -v previous="$previous_ticks" -v hz="$ticks" -v pages="$total_pages" -v bytes="$page_size" '
      BEGIN {
        if (at > before && total >= previous)
          printf "%.2f %.2f", 100 * (total - previous) / hz / (at - before), pages * bytes / 1048576
      }
    ')
  [ -z "$sample" ] || emit "$sample"
  previous_at=$at
  previous_ticks=$total_ticks
  sleep 2
done

wait "$run_pid"
status=$?
# For a short run that finishes before the first snapshot, use its measured
# lifetime CPU and peak RSS when GNU time is available.
if [ "$sequence" -eq 0 ] && [ -s "$metrics_dir/time" ]; then
  sample=$(LC_ALL=C awk 'NF == 4 && $3 > 0 && $4 > 0 {
    printf "%.2f %.2f", 100 * ($1 + $2) / $3, $4 / 1024
  }' "$metrics_dir/time")
  [ -z "$sample" ] || emit "$sample"
fi
exit "$status"
`;

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export function withRunTelemetry(launch: string, marker: string): string {
  const script = `set -- ${shellQuote(marker)} ${shellQuote(launch)}\n${sampleRun}`;
  // Keep the command intact when an SSH gateway passes it through another shell.
  return `printf %s '${Buffer.from(script).toString('base64')}' | base64 -d | bash`;
}

export type RunSample = { sequence: number; cpu: number; memory: number };

/** A frame can be split across output records by the SSH transport. */
export function readRunTelemetry(previous: string, chunk: string, marker: string) {
  const prefix = FRAME_START + marker + ' ';
  let remaining = previous + chunk;
  let text = '';
  const samples: RunSample[] = [];

  while (remaining) {
    const start = remaining.indexOf(FRAME_START);
    if (start < 0) {
      text += remaining;
      return { text, samples, pending: '' };
    }
    text += remaining.slice(0, start);
    remaining = remaining.slice(start);
    if (remaining.length < prefix.length && prefix.startsWith(remaining)) break;
    if (!remaining.startsWith(prefix)) {
      text += FRAME_START;
      remaining = remaining.slice(1);
      continue;
    }

    const end = remaining.indexOf(FRAME_END, prefix.length);
    if (end < 0 && remaining.length <= 160 && !remaining.includes(FRAME_START, 1)) break;
    if (end < 0 || end > 160) {
      remaining = remaining.slice(prefix.length);
      continue;
    }
    const match = /^(\d+) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)$/.exec(remaining.slice(prefix.length, end));
    if (match) {
      const [, sequence, cpu, memory] = match.map(Number);
      if (Number.isSafeInteger(sequence) && sequence > 0 && Number.isFinite(cpu) && Number.isFinite(memory)) {
        samples.push({ sequence, cpu, memory });
      }
    }
    remaining = remaining.slice(end + 1).replace(/^(?:\r\n?|\n)/, '');
  }
  return { text, samples, pending: remaining };
}
