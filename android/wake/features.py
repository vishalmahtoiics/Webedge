import feat,numpy as np,soundfile as sf,glob,random,pickle,sys,csv
from concurrent.futures import ProcessPoolExecutor
from scipy.signal import fftconvolve, butter, lfilter
SR=16000; W=8
def rd(f): return sf.read(f,dtype='float32')[0]
FL={k:sorted(glob.glob(f'fl/hi_in/audio/{k}/*.wav')) for k in('train','dev','test')}
SC=sorted(f for f in glob.glob('sc/*/*.wav') if '_background' not in f); random.Random(5).shuffle(SC)
spk=lambda f:int(f.split('/')[-1].split('_')[0],16)%10
SCtr=[f for f in SC if spk(f)<8][:26000]; SCte=[f for f in SC if spk(f)>=8][:9000]
BG=[rd(f) for f in sorted(glob.glob('sc/_background_noise_/*.wav'))]
def rir(r):
    t=r.uniform(.08,.6); n=int(SR*t); h=np.random.RandomState(r.randrange(1<<30)).randn(n)*np.exp(-6.9*np.arange(n)/n)
    h*=r.uniform(.05,.5)/np.sqrt((h**2).sum()); h[0]=1; return h.astype('f')
def colour(y,r):
    if r.random()<.5: y=fftconvolve(y,rir(r))[:len(y)]
    if r.random()<.3: b,a=butter(1,r.uniform(2500,7000)/8000); y=lfilter(b,a,y)
    if r.random()<.3: b,a=butter(1,r.uniform(80,400)/8000,'high'); y=lfilter(b,a,y)
    return y
def noise(n,r,talk):
    k=r.random()
    if k<.45: b=r.choice(BG); i=r.randrange(len(b)-n); return b[i:i+n]
    if k<.7: b=rd(r.choice(talk)); b=np.resize(b,max(n,len(b))); i=r.randrange(len(b)-n+1); return b[i:i+n]
    e=np.random.RandomState(r.randrange(1<<30)).randn(n); return np.cumsum(e)-np.cumsum(e).mean() if k>.9 else e
def mix(y,r,talk):
    p=np.sqrt((y**2).mean())+1e-6
    if r.random()<.85:
        z=noise(len(y),r,talk); z=z/(np.sqrt((z**2).mean())+1e-6); y=y+z*p*10**(-r.uniform(3,30)/20)
    y=y/(abs(y).max()+1e-6)*10**(-r.uniform(0,40)/20); return y.astype('f')
def chunks(L,n): return [L[i::n] for i in range(n)]
def pos(a):
    clips,reps,seed,split=a; M=feat.sess('melspectrogram.onnx');E=feat.sess('embedding_model.onnx'); r=random.Random(seed); np.random.seed(seed); X=[];G=[]
    talk=FL[split]
    for ci,c in enumerate(clips):
        for _ in range(reps):
            pre=int(SR*r.uniform(1.6,2.0)); post=int(SR*.5); y=np.zeros(pre+len(c)+post,'f'); y[pre:pre+len(c)]=c
            if r.random()<.35: # talking right before / after
                b=rd(r.choice(talk)); g=.7/(abs(b).max()+1e-6)*r.uniform(.4,1)
                k=int(SR*r.uniform(.05,.5))
                if r.random()<.5: q=b[:pre-k]; y[pre-k-len(q):pre-k]+=q*g
                if r.random()<.7 and post-k//4>0: q=b[len(b)//3:][:post-k//4]; y[pre+len(c)+k//4:][:len(q)]+=q*g
            y=mix(colour(y,r),r,talk); e=feat.embed(y,M,E)
            # embedding i ends at sample i*1280+76*160+240
            end=pre+len(c); w=[i for i in range(W-1,len(e)) if 0<=i*1280+12400-end<=3600]
            X.append(np.stack([e[i-W+1:i+1].ravel() for i in w]).astype('f2')); G.append(len(w))
    return X
def streams(a):
    kind,items,seed,split,aug=a; M=feat.sess('melspectrogram.onnx');E=feat.sess('embedding_model.onnx'); r=random.Random(seed); out=[]
    buf=[];n=0
    def flush():
        y=np.concatenate(buf); y=mix(colour(y,r),r,FL[split]) if aug else y; out.append(feat.embed(y,M,E).astype('f2'))
    for it in items:
        y=rd(it) if isinstance(it,str) else it
        if aug: y=y*r.uniform(.3,1)
        buf+=[y,np.zeros(int(SR*r.uniform(0,.35)),'f')]; n+=len(y)
        if n>SR*20: flush(); buf=[];n=0
    if n>SR*2: flush()
    return out
def go(f,J):
    with ProcessPoolExecutor(4) as p: return [x for l in p.map(f,J) for x in l]
if __name__=='__main__':
    D={}
    if sys.argv[1]=='real':
        D['fl_tr']=go(streams,[('f',c,i,'train',False) for i,c in enumerate(chunks(FL['train'],8))])
        D['fl_tr2']=go(streams,[('f',c,20+i,'train',True) for i,c in enumerate(chunks(FL['train'],8))])
        D['sc_tr']=go(streams,[('f',c,40+i,'train',True) for i,c in enumerate(chunks(SCtr,8))])
        D['fl_te']=go(streams,[('f',c,60+i,'test',False) for i,c in enumerate(chunks(FL['test']+FL['dev'],8))])
        D['sc_te']=go(streams,[('f',c,80+i,'test',False) for i,c in enumerate(chunks(SCte,8))])
        D['bg']=go(streams,[('f',[b],90+i,'train',False) for i,b in enumerate(BG)])
        pickle.dump(D,open('real.pkl','wb'))
    else:
        S=pickle.load(open('clips.pkl','rb'))
        for k,n in (('pos_tr',5),('pos_extra',4),('pos_te_en',2),('pos_te_hi',2)):
            sp='test' if 'te' in k.split('_') else 'train'; D[k]=go(pos,[(c,n,100+i,sp) for i,c in enumerate(chunks(S[k],8))])
        for k,n in (('neg_tr',4),('neg_te',1)):
            D[k]=go(streams,[('s',c,200+i+50*j,'train' if 'tr' in k else 'test',True) for j in range(n) for i,c in enumerate(chunks(S[k],8))])
        pickle.dump(D,open('syn.pkl','wb'))
    print({k:(len(v),sum(map(len,v)),round(sum(map(len,v))*.08/3600,2)) for k,v in D.items()})
