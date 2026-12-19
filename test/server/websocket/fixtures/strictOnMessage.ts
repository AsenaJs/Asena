import type { Socket } from '../../../../lib/server/web/websocket/AsenaSocket';
import { AsenaWebSocketService } from '../../../../lib/server/web/websocket/AsenaWebSocketService';

export class Existing extends AsenaWebSocketService<{ userId: string }> {
  protected onMessage(ws: Socket<{ userId: string }>, message: Buffer | string): void {
    void [ws.data.values.userId, message.length];
  }
}

export class ExistingAsync extends AsenaWebSocketService {
  protected override async onMessage(_ws: Socket, message: string | Buffer): Promise<void> {
    void message.length;
  }
}

export class AsArrayBuffer extends AsenaWebSocketService {
  protected onMessage(ws: Socket, message: string | ArrayBuffer): void {
    ws.binaryType = 'arraybuffer';
    void (typeof message === 'string' ? message.length : message.byteLength);
  }
}

export class AsUint8Array extends AsenaWebSocketService {
  protected onMessage(_ws: Socket, message: string | Uint8Array): void {
    void message.length;
  }
}

export class AsBlob extends AsenaWebSocketService {
  protected onMessage(_ws: Socket, message: string | Blob): void {
    void (typeof message === 'string' ? message.length : message.size);
  }
}
