import numpy as np,pickle,time,sys
W=10; PH=pickle.load(open('phrf.pkl','rb')); iso=pickle.load(open('iso.pkl','rb'))['iso_tr']; iso_tr=iso[len(iso)//12:]; iso_te=iso[:len(iso)//12]; rng=np.random.RandomState(0); g2=np.random.default_rng(0)
R=pickle.load(open('real.pkl','rb')); S=pickle.load(open('syn.pkl','rb')); U=pickle.load(open('ur.pkl','rb'))
def win(L): # all windows, float16
    return np.concatenate([np.lib.stride_tricks.sliding_window_view(e,(W,96))[:,0].reshape(-1,W*96) for e in L if len(e)>=W])
final=len(sys.argv)>1
if not final: # the left-out Hindi voice must be absent here too, or the network learns that voice means "no"
    import random
    near_n=len(iso)//2; o=list(range(near_n)); random.Random(1).shuffle(o); o=[x for i in range(16) for x in o[i::16]]; keep=[e for i,e in enumerate(iso) if o[i//2]>=1320]
    iso_tr=keep[len(keep)//12:]; iso_te=keep[:len(keep)//12]
P=np.concatenate(PH['pos_tr']+(PH['pos_extra'] if final else []))
N=[win(R[k]) for k in ('fl_tr','fl_tr2','sc_tr','bg')]+[win(S['neg_tr']+(pickle.load(open('extra.pkl','rb'))['neg_extra'] if final else [])),win(U['ur_tr']),win(iso_tr),win(PH['near_tr']+(PH['near_extra'] if final else []))]
wt=[1,1,.8,.3,1.2,1,2,3]; print(P.shape,[n.shape for n in N])
mu=N[0][::50].astype('f').mean(0); sd=N[0][::50].astype('f').std(0)+1e-3
H=128
def init(a,b): return (rng.randn(a,b)*np.sqrt(2/a)).astype('f')
T=[init(W*96,H),np.zeros(H,'f'),init(H,H),np.zeros(H,'f'),init(H,1),np.zeros(1,'f')]
m=[np.zeros_like(t) for t in T]; v=[np.zeros_like(t) for t in T]
def fwd(x):
    a=np.maximum(((x-mu)/sd)@T[0]+T[1],0); b=np.maximum(a@T[2]+T[3],0); return a,b,(b@T[4]+T[5])[:,0]
def score(X):
    return np.concatenate([fwd(X[i:i+8192].astype('f'))[2] for i in range(0,len(X),8192)])
hard=[None]*len(N)
t0=time.time(); steps=8000; t=0
for st in range(steps):
    if st%500==0: print(st,round(time.time()-t0),flush=True)
    if st in (800,2000,3500,5000,6500):
        for i,n in enumerate(N):
            q=score(n); k=min(len(n)//20,20000); hard[i]=np.argpartition(-q,k)[:k]
        print(st,time.time()-t0,[round(float((score(n[h[:4000]])>0).mean()),3) for n,h in zip(N,hard)],flush=True)
    xs=[P[rng.randint(len(P),size=256)]]
    for i,n in enumerate(N):
        c=int(170*wt[i]); xs.append(n[rng.randint(len(n),size=c)])
        if hard[i] is not None: xs.append(n[hard[i][rng.randint(len(hard[i]),size=c)]])
    x=np.concatenate(xs).astype('f'); y=np.zeros(len(x),'f'); y[:256]=1
    x0=(x-mu)/sd; x0*=(g2.random(x0.shape,dtype='f')>.12)/np.float32(.88)
    a=np.maximum(x0@T[0]+T[1],0); d1=(g2.random(a.shape,dtype='f')>.3)/np.float32(.7); a=a*d1
    b=np.maximum(a@T[2]+T[3],0); d2=(g2.random(b.shape,dtype='f')>.3)/np.float32(.7); b=b*d2
    z=(b@T[4]+T[5])[:,0]; p=1/(1+np.exp(-z)); w=np.where(y>0,1/256,2.5/(len(x)-256)).astype('f'); g=((p-y*.98-.005)*w)[:,None].astype('f')
    G=[0]*6; G[4]=b.T@g; G[5]=g.sum(0); gb=(g@T[4].T)*d2*(b>0); G[2]=a.T@gb; G[3]=gb.sum(0); ga=(gb@T[2].T)*d1*(a>0); G[0]=x0.T@ga; G[1]=ga.sum(0)
    t+=1; lr=1e-3*.5*(1+np.cos(np.pi*st/steps))+1e-5
    for i in range(6):
        gg=G[i].astype('f')+(1e-4*T[i] if T[i].ndim>1 else 0); m[i]=.9*m[i]+.1*gg; v[i]=.999*v[i]+.001*gg*gg
        T[i]=(T[i]-lr*(m[i]/(1-.9**t))/(np.sqrt(v[i]/(1-.999**t))+1e-8)).astype('f')
pickle.dump((mu,sd,T),open('final.pkl' if final else 'dev.pkl','wb')); print('trained',time.time()-t0)
def fires(z,th,k): # events in a stream with a rest
    n=0;s=0;r=0
    for q in z:
        r=max(0,r-1); s=s+1 if q>=th else 0
        if s>=k and r==0: n+=1;r=12
    return n
near=[score(np.lib.stride_tricks.sliding_window_view(e,(W,96))[:,0].reshape(-1,W*96)) for e in iso_te]
near2={k:[score(np.lib.stride_tricks.sliding_window_view(e,(W,96))[:,0].reshape(-1,W*96)) for e in PH[k]] for k in ('near_te','name_te')}
lg=lambda p:np.log(p/(1-p))
test={k:[score(np.lib.stride_tricks.sliding_window_view(e,(W,96))[:,0].reshape(-1,W*96)) for e in L if len(e)>=W] for k,L in (('fl_te',R['fl_te']),('sc_te',R['sc_te']),('ur_te',U['ur_te']),('neg_te',S['neg_te']))}
pt={k:[score(x) for x in PH[k]] for k in ('pos_te_en','pos_te_hi','pos_extra')}
for k in (1,2):
    for p in (.2,.35,.5,.65,.8,.9,.95):
        th=lg(p); r={a:round(float(np.mean([fires(z,th,k)>0 for z in L])),3) for a,L in pt.items()}
        f={a:round(sum(fires(z,th,k) for z in L)/(sum(map(len,L))*.08/3600),2) for a,L in test.items()}
        print(k,p,'near',round(float(np.mean([fires(z,lg(p),k)>0 for z in near])),3),{a:round(float(np.mean([fires(z,lg(p),k)>0 for z in L])),3) for a,L in near2.items()},r,'per hour',f)
