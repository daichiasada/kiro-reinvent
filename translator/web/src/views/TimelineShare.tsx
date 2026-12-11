import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Heading } from '@astryxdesign/core/Heading';
import { AppIcon } from './TimelineParts';
import { TimelineSyncShare } from './TimelineSyncShare';

interface Props {
  isOpen: boolean;
  onOpenChange: (o: boolean) => void;
}

/** 共有リンク: the management sheet of the read-only app share (create, sync, copy URL, revoke, AI token). Nothing else is published from here. */
export function TimelineShare({ isOpen, onOpenChange }: Props) {
  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="共有リンク" height="tall">
      <div className="sheet-col" data-testid="tl-share-sheet">
        <Heading level={3}><span className="with-icon"><AppIcon name="link" size={20} color="accent" />共有リンク</span></Heading>
        <TimelineSyncShare isOpen={isOpen} />
      </div>
    </BottomSheet>
  );
}
