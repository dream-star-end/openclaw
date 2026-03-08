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

# Trim goals.json progress arrays (keep last 14 entries)
for workspace_dir in "$OPENCLAW_DIR"/workspace-*/; do
  goals_file="$workspace_dir/goals.json"
  [ -f "$goals_file" ] || continue
  agent=$(basename "$workspace_dir" | sed 's/workspace-//')

  python3 -c "
import json, sys
with open('$goals_file') as f:
    data = json.load(f)
changed = False
for g in data.get('goals', []):
    prog = g.get('progress', [])
    if len(prog) > 14:
        g['progress'] = prog[-14:]
        changed = True
    learn = g.get('learnings', [])
    if len(learn) > 20:
        g['learnings'] = learn[-20:]
        changed = True
if changed:
    with open('$goals_file', 'w') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    print(f'[$agent] Trimmed goals.json')
" 2>/dev/null
done

echo "Memory cleanup complete: $(date)"
