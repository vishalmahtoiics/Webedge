import numpy as np, onnxruntime as ort
def sess(p,n=1):
    o=ort.SessionOptions(); o.intra_op_num_threads=n; o.inter_op_num_threads=1; return ort.InferenceSession(p,o)
# 16 kHz floats -1..1 -> embeddings, one per 80 ms, exactly as a stream would give them
def embed(y,M,E,batch=256):
    x=(np.clip(y,-1,1)*32767).astype('f')[None]
    m=M.run(None,{M.get_inputs()[0].name:x})[0].squeeze()/10+2
    n=(len(m)-76)//8+1
    if n<1: return np.zeros((0,96),'f')
    w=np.lib.stride_tricks.sliding_window_view(m,(76,32))[::8,0][:n,...,None].astype('f')
    return np.concatenate([E.run(None,{E.get_inputs()[0].name:w[i:i+batch]})[0].reshape(-1,96) for i in range(0,n,batch)])
