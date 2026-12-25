/**
 * RemoteTagCloud — the rail's room and project chips for the one other computer shown (Dec 25 2026): RailTagCloud over
 * that computer's rooms (`remoteTags`). Its choices are remoteRailStore's, never this computer's room filter.
 */
import type { RailTagChip } from '@/lib/railTags';
import { useRemoteRailStore } from '@/stores/remoteRailStore';
import { TagCloud } from './RailTagCloud';

export default function RemoteTagCloud({ computerId, roomChips, projectChips }: {
  computerId: string;
  roomChips: readonly RailTagChip[];
  projectChips: readonly RailTagChip[];
}) {
  const toggle = useRemoteRailStore((s) => s.toggle);
  const clear = useRemoteRailStore((s) => s.clear);
  return (
    <TagCloud
      roomChips={roomChips}
      projectChips={projectChips}
      onToggleRoom={(id) => toggle(computerId, 'rooms', id)}
      onToggleProject={(key) => toggle(computerId, 'projects', key)}
      onClear={clear}
    />
  );
}
