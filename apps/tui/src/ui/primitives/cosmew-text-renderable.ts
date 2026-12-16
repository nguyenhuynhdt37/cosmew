import {TextRenderable} from '@opentui/core';
import {extend} from '@opentui/solid';

export class CosmewText extends TextRenderable {
  private composingFrame = false;

  override requestRender() {
    if (!this.composingFrame) super.requestRender();
  }

  // OpenTUI xả thay đổi từ các hook đồng bộ này trước khi
  // lượt vẽ gốc hiện tại kết thúc. Yêu cầu renderer thứ hai chỉ vẽ lại
  // cùng các ô đó. Yêu cầu từ nhập liệu và tác vụ bất đồng bộ vẫn được lập lịch.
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
