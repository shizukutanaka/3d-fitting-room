import { garmentNormalBatch, type ClothInput } from './clothNormals';

self.onmessage = ({ data }: MessageEvent<ClothInput[]>) => {
  self.postMessage('started');
  const maps = garmentNormalBatch(data);
  self.postMessage(maps, { transfer: maps.map((map) => map.buffer) });
};
