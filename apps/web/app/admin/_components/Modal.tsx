'use client';

import type { ReactNode } from 'react';

/** 管理后台通用弹窗：复用全局 .modal-mask / .modal 样式，不引入新依赖。 */
export default function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="modal-mask" onClick={onClose}>
      <div
        className="modal"
        style={wide ? { maxWidth: 760, maxHeight: '88vh', overflowY: 'auto' } : { maxHeight: '88vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between" style={{ marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <button className="mini-btn" type="button" onClick={onClose}>关闭</button>
        </div>
        {children}
      </div>
    </div>
  );
}
