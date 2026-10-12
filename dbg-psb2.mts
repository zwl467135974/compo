import { createCanvas } from '@napi-rs/canvas';
class W {
  private parts: Buffer[] = [];
  u8(v: number) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff); this.parts.push(b); return this; }
  u16(v: number) { const b = Buffer.alloc(2); b.writeUInt16BE(v); this.parts.push(b); return this; }
  i16(v: number) { const b = Buffer.alloc(2); b.writeInt16BE(v); this.parts.push(b); return this; }
  u32(v: number) { const b = Buffer.alloc(4); b.writeUInt32BE(v); this.parts.push(b); return this; }
  i32(v: number) { const b = Buffer.alloc(4); b.writeInt32BE(v); this.parts.push(b); return this; }
  u64(v: number) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v)); this.parts.push(b); return this; }
  i64(v: number) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); this.parts.push(b); return this; }
  ascii(s: string) { this.parts.push(Buffer.from(s, 'latin1')); return this; }
  bytes(b: Buffer) { this.parts.push(Buffer.from(b)); return this; }
  pascal(s: string) { this.u8(s.length); this.ascii(s); this.bytes(Buffer.alloc((4 - ((s.length + 1) % 4)) % 4)); return this; }
  build() { return Buffer.concat(this.parts); }
}
// Square record only, tiny: rect 8,8,24,24; 5 channels of 1 byte value
const extra = new W().u64(18).bytes(Buffer.alloc(18, 7)).u64(0).pascal('Square').build();
console.log('extra.length =', extra.length);
const rec = new W();
rec.i64(8).i64(8).i64(24).i64(24);
rec.u16(5);
for (let i = 0; i < 5; i++) rec.i16(0).u64(3); // 2+1 byte channels
rec.ascii('8BIM').ascii('mul');
rec.u8(255).u8(0).u8(0).u8(0);
rec.u64(extra.length).bytes(extra);
const buf = rec.build();
console.log('rec.length =', buf.length);
// find 'mul' and dump around it
const at = buf.indexOf('mul');
console.log('mul at', at, 'extraLen should start', at + 4);
console.log(buf.subarray(at, at + 24).toString('hex').match(/.{1,2}/g)?.join(' '));
