import onnx,pickle,numpy as np,sys
from onnx import helper as h,numpy_helper as nh,TensorProto as T
mu,sd,P=pickle.load(open(sys.argv[1],'rb')); W0=(P[0]/sd[:,None]).astype('f'); b0=(P[1]-(mu/sd)@P[0]).astype('f')
I=[nh.from_array(a.astype('f'),n) for a,n in((W0,'w0'),(b0,'b0'),(P[2],'w1'),(P[3],'b1'),(P[4],'w2'),(P[5],'b2'))]
N=[h.make_node('Gemm',['features','w0','b0'],['a']),h.make_node('Relu',['a'],['ar']),h.make_node('Gemm',['ar','w1','b1'],['b']),h.make_node('Relu',['b'],['br']),h.make_node('Gemm',['br','w2','b2'],['c']),h.make_node('Sigmoid',['c'],['name'])]
g=h.make_graph(N,'vasu',[h.make_tensor_value_info('features',T.FLOAT,[1,W0.shape[0]])],[h.make_tensor_value_info('name',T.FLOAT,[1,1])],I)
m=h.make_model(g,opset_imports=[h.make_opsetid('',13)],ir_version=8); onnx.checker.check_model(m); onnx.save(m,sys.argv[2])
