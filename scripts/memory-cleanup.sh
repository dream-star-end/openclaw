#!/bin/bash
# Memory cleanup script - archive old DATED memory files to prevent unbounded growth
# Run via cron: 0 3 * * 0  bash /path/to/memory-cleanup.sh
#
# IMPORTANT: Only archives dated files (202X-MM-DD*.md)
# NEVER touches permanent knowledge files (agent-capabilities.md, toutiao-content-guide.md, etc.)
# NEVER touches MEMORY.md (long-term memory, auto-loaded by bootstrap)

OPENCLAW_DIR="${OPENCLAW_DIR:-$HOME/.openclaw}"
RETENTION_DAYS=7
ARCHIVE_DIR="$OPENCLAW_DIR/memory-archive"

mkdir -p "$ARCHIVE_DIR"

for workspace_dir in "$OPENCLAW_DIR"/workspace-*/; do
  agent=$(basename "$workspace_dir" | sed 's/workspace-//')
  memory_dir="$workspace_dir/memory"
  [ -d "$memory_dir" ] || continue

  agent_archive="$ARCHIVE_DIR/$agent"
  mkdir -p "$agent_archive"

  # ONLY archive DATED daily files (pattern: 202X-MM-DD*.md) older than RETENTION_DAYS
  # This preserves permanent files like agent-capabilities.md, toutiao-content-guide.md, etc.
  find "$memory_dir" -maxdepth 1 -name "202?-??-??*.md" -mtime +$RETENTION_DAYS -print0 | while IFS= read -r -d '' f; do
    mv "$f" "$agent_archive/"
    echo "[$agent] Archived: $(basename "$f")"
  done

  # Archive reflection files older than RETENTION_DAYS
  reflection_dir="$memory_dir/reflection"
  if [ -d "$reflection_dir" ]; then
    mkdir -p "$agent_archive/reflection"
    find "$reflection_dir" -name "202?-??-??.md" -mtime +$RETENTION_DAYS -print0 | while IFS= read -r -d '' f; do
      mv "$f" "$agent_archive/reflection/"
      echo "[$agent] Archived reflection: $(basename "$f")"
    done
  fi

  # Clean old drafts (keep last 20)
  drafts_dir="$memory_dir/drafts"
  if [ -d "$drafts_dir" ]; then
    count=$(ls "$drafts_dir"/*.md 2>/dev/null | wc -l)
    if [ "$count" -gt 20 ]; then
      excess=$((count - 20))
      mkdir -p "$agent_archive/drafts"
      ls -t "$drafts_dir"/*.md | tail -$excess | while read f; do
        mv "$f" "$agent_archive/drafts/"
        echo "[$agent] Archived draft: $(basename "$f")"
      done
    fi
  fi
done

# Trim goals.json: progress ≤7, learnings ≤15, total goals ≤10
for workspace_dir in "$OPENCLAW_DIR"/workspace-*/; do
  goals_file="$workspace_dir/goals.json"
  [ -f "$goals_file" ] || continue
  agent=$(basename "$workspace_dir" | sed 's/workspace-//')

  python3 -c "
import json
MAX_PROGRESS = 7
MAX_LEARNINGS = 15
MAX_GOALS = 10
with open('$goals_file') as f:
    data = json.load(f)
changed = False
goals = data.get('goals', [])
if len(goals) > MAX_GOALS:
    data['goals'] = goals[-MAX_GOALS:]
    goals = data['goals']
    changed = True
for g in goals:
    prog = g.get('progress', [])
    if len(prog) > MAX_PROGRESS:
        g['progress'] = prog[-MAX_PROGRESS:]
        changed = True
    learn = g.get('learnings', [])
    if len(learn) > MAX_LEARNINGS:
        seen = set()
        deduped = []
        for item in reversed(learn):
            key = item.strip().lower() if isinstance(item, str) else str(item).strip().lower()
            if key not in seen:
                seen.add(key)
                deduped.append(item)
        deduped.reverse()
        g['learnings'] = deduped[-MAX_LEARNINGS:]
        changed = True
if changed:
    with open('$goals_file', 'w') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    print(f'[$agent] Trimmed goals.json')
" 2>/dev/null
done

# Rotate commitment-log.jsonl (keep last 200 entries)
for workspace_dir in "$OPENCLAW_DIR"/workspace-*/; do
  evo_dir="$workspace_dir/.openclaw-evolution"
  log_file="$evo_dir/commitment-log.jsonl"
  [ -f "$log_file" ] || continue
  agent=$(basename "$workspace_dir" | sed 's/workspace-//')
  lines=$(wc -l < "$log_file")
  if [ "$lines" -gt 200 ]; then
    tail -200 "$log_file" > "$log_file.tmp" && mv "$log_file.tmp" "$log_file"
    echo "[$agent] Rotated commitment-log.jsonl ($lines → 200)"
  fi
done

# Rotate feedback-store.jsonl (keep last 500 entries)
for workspace_dir in "$OPENCLAW_DIR"/workspace-*/; do
  fb_file="$workspace_dir/feedback-store.jsonl"
  [ -f "$fb_file" ] || continue
  agent=$(basename "$workspace_dir" | sed 's/workspace-//')
  lines=$(wc -l < "$fb_file")
  if [ "$lines" -gt 500 ]; then
    tail -500 "$fb_file" > "$fb_file.tmp" && mv "$fb_file.tmp" "$fb_file"
    echo "[$agent] Rotated feedback-store.jsonl ($lines → 500)"
  fi
done

# Trim workflow-patterns.json (keep top 50 by count)
for workspace_dir in "$OPENCLAW_DIR"/workspace-*/; do
  wp_file="$workspace_dir/workflow-patterns.json"
  [ -f "$wp_file" ] || continue
  agent=$(basename "$workspace_dir" | sed 's/workspace-//')
  python3 -c "
import json
with open('$wp_file') as f:
    patterns = json.load(f)
if not isinstance(patterns, list) or len(patterns) <= 50:
    exit()
patterns.sort(key=lambda p: p.get('count', 0), reverse=True)
with open('$wp_file', 'w') as f:
    json.dump(patterns[:50], f, indent=2, ensure_ascii=False)
print(f'[$agent] Trimmed workflow-patterns.json ({len(patterns)} → 50)')
" 2>/dev/null
done

echo "Memory cleanup complete: $(date)"
