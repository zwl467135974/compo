import ort from 'onnxruntime-node';
const session = await ort.InferenceSession.create('models/u2netp.onnx');
console.log('inputs:', session.inputNames, 'outputs:', session.outputNames);
