import { IconButton } from '@astryxdesign/core/IconButton';
import { Slider } from '@astryxdesign/core/Slider';
import type { CameraZoom } from '../lib/zoom';
import { iconEl } from '../ui/icons';

/** Zoom slider with ± buttons, floated over the live camera. Pinching the picture does the same. */
export function ZoomControl({ z, className }: { z: CameraZoom; className?: string }) {
  const nudge = (d: number) => z.setZoom(z.zoom + d);
  return (
    <div className={`zoom-ctl ${className ?? ''}`} data-testid="cam-zoom" data-zoom={z.zoom.toFixed(2)} data-native={z.native ? '1' : '0'}>
      <IconButton label="ズームアウト" icon={iconEl('zoomOut')} size="sm" onClick={() => nudge(-Math.max(z.step, 0.5))} isDisabled={z.zoom <= z.min} data-testid="cam-zoom-out" />
      <div className="zoom-slider">
        <Slider
          label="ズーム"
          isLabelHidden
          value={z.zoom}
          min={z.min}
          max={z.max}
          step={z.step}
          onChange={z.setZoom}
          formatValue={(v) => `${v.toFixed(1)}倍`}
          valueDisplay="text"
          width="100%"
        />
      </div>
      <IconButton label="ズームイン" icon={iconEl('zoomIn')} size="sm" onClick={() => nudge(Math.max(z.step, 0.5))} isDisabled={z.zoom >= z.max} data-testid="cam-zoom-in" />
    </div>
  );
}
