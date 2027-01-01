import features,pickle,glob
if __name__=='__main__':
    U={k:sorted(glob.glob(f'fl/ur_pk/audio/{k}/*.wav')) for k in('train','dev','test')}; D={}
    D['ur_tr']=features.go(features.streams,[('f',c,300+i,'train',i%2==1) for i,c in enumerate(features.chunks(U['train'],16))])
    D['ur_te']=features.go(features.streams,[('f',c,340+i,'test',False) for i,c in enumerate(features.chunks(U['dev']+U['test'],8))])
    print({k:(len(v),round(sum(map(len,v))*.08/3600,2)) for k,v in D.items()}); pickle.dump(D,open('ur.pkl','wb'))
