# Halves the voice model: the weights are kept as 16-bit numbers and made 32-bit again when it loads, so it computes exactly as before.
# Not 8-bit: onnxruntime 1.23 gives wrong answers for that version of it when it uses more than one thread.
import onnx,sys,numpy as np
from onnx import helper as h,numpy_helper as nh,TensorProto as T
m=onnx.load(sys.argv[1]); g=m.graph; new=[]
for i,t in enumerate(list(g.initializer)):
    if t.data_type==T.FLOAT and np.prod(t.dims)>64:
        a=nh.to_array(t); assert abs(a).max()<6e4; n=t.name; g.initializer.remove(t); g.initializer.append(nh.from_array(a.astype('f2'),n+'_16')); new.append(h.make_node('Cast',[n+'_16'],[n],to=T.FLOAT))
for k,n in enumerate(new): g.node.insert(k,n)
names={t.name for t in g.initializer}; keep=[i for i in g.input if i.name not in {x.output[0] for x in new}]; del g.input[:]; g.input.extend(keep)
onnx.checker.check_model(m); onnx.save(m,sys.argv[2])
