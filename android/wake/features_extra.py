import clips,features,pickle
if __name__=='__main__':
    P=clips.HI[0]; c=clips.many([('neg',P,150,1500+i,0,1) for i in range(8)]); D={}
    D['neg_extra']=features.go(features.streams,[('s',q,1600+i+50*j,'train',True) for j in range(3) for i,q in enumerate(features.chunks(c,8))]); print(len(c),sum(map(len,D['neg_extra']))*.08/3600)
    pickle.dump(D,open('extra.pkl','wb'))
