import * as React from 'react';
import { Slider } from '@pikoloo/darwin-ui';

type SliderProps = React.ComponentProps<typeof Slider>;

interface AccessibleSliderProps extends SliderProps {
  /** Accessible name announced for the slider (e.g. "Seek", "Volume"). */
  label: string;
}

/**
 * Wraps darwin-ui's `Slider` and gives its `[role="slider"]` node an
 * accessible name.
 *
 * `Slider` renders its own `div[role="slider"]` and does not accept or
 * forward aria props, so an unnamed range input is all axe sees
 * (`aria-input-field-name`, serious). Setting the attribute on the rendered
 * node is the smallest fix that keeps the macOS slider visuals and adds no
 * new control. If upstream ever forwards `aria-label`, prefer passing it
 * through `extraProps` and drop the effect.
 */
export function AccessibleSlider({ label, ...sliderProps }: AccessibleSliderProps) {
  const hostRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const node = hostRef.current?.querySelector<HTMLElement>('[role="slider"]');
    if (node) node.setAttribute('aria-label', label);
  }, [label]);

  return (
    <div ref={hostRef} className="w-full">
      <Slider {...sliderProps} />
    </div>
  );
}
