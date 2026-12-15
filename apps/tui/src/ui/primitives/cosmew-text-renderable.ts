import {TextRenderable} from '@opentui/core';
import {extend} from '@opentui/solid';

export class CosmewText extends TextRenderable {
  private composingFrame = false;

  override requestRender() {
    if (!this.composingFrame) super.requestRender();
  }

  // OpenTUI flushes the changes from these synchronous hooks before the
  // current native paint finishes. A second renderer request only re-paints
  // the same cells. Requests from input and asynchronous work still schedule.
  override _runLifecyclePass() {
    this.composingFrame = true;
    try {
      super._runLifecyclePass();
    } finally {
      this.composingFrame = false;
    }
  }

  protected override onLayoutResize(width: number, height: number) {
    this.composingFrame = true;
    try {
      super.onLayoutResize(width, height);
    } finally {
      this.composingFrame = false;
    }
  }

  protected override onResize(width: number, height: number) {
    super.onResize(width, height);
    this.onSizeChange?.call(this);
  }
}

extend({cosmew_text: CosmewText});

declare module '@opentui/solid' {
  interface OpenTUIComponents {
    cosmew_text: typeof CosmewText;
  }
}
