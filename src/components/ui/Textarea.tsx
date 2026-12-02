import React from 'react';
import { Textarea as DarwinTextarea, type TextareaProps as DarwinTextareaProps } from '@pikoloo/darwin-ui';

export interface TextareaProps extends DarwinTextareaProps {
  /** Kept for existing callers; Darwin UI supplies the field styling. */
  glass?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ glass: _glass, ...props }, ref) => <DarwinTextarea ref={ref} {...props} />
);

Textarea.displayName = 'Textarea';
