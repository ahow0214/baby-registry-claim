import numpy as np
from PIL import Image
import sys

def recolor_rgba(arr):
    rgb = arr[...,:3].astype(np.float32)/255.0
    a = arr[...,3]
    mx = rgb.max(axis=2); mn = rgb.min(axis=2); d = mx-mn
    hue = np.zeros_like(mx)
    r,g,b = rgb[...,0],rgb[...,1],rgb[...,2]
    safe = np.where(d==0,1,d)
    idx = (d>1e-6) & (mx==r); hue[idx] = (60*((g-b)/safe)[idx])%360
    idx = (d>1e-6) & (mx==g); hue[idx] = 60*((b-r)/safe)[idx]+120
    idx = (d>1e-6) & (mx==b); hue[idx] = 60*((r-g)/safe)[idx]+240
    sat = np.where(mx>0, d/np.where(mx==0,1,mx), 0)
    val = mx
    w = np.clip((hue-14)/8,0,1)*np.clip((72-hue)/10,0,1)*np.clip((sat-0.15)/0.15,0,1)*(a>10)
    new_sat = sat+(0.82-sat)*w
    new_val = np.clip(val + (0.98-val)*0.5*w, 0, 1)
    hue = hue + (48-hue)*0.85*w
    h = hue/60.0
    c = new_val*new_sat
    x = c*(1-np.abs(h%2-1))
    m = new_val-c
    out = np.zeros_like(rgb)
    conds = [(h<1),(h>=1)&(h<2),(h>=2)&(h<3),(h>=3)&(h<4),(h>=4)&(h<5),(h>=5)]
    comps = [(c,x,None),(x,c,None),(None,c,x),(None,x,c),(x,None,c),(c,None,x)]
    for cond,(rr,gg,bb) in zip(conds,comps):
        if rr is not None: out[...,0]=np.where(cond,rr,out[...,0])
        if gg is not None: out[...,1]=np.where(cond,gg,out[...,1])
        if bb is not None: out[...,2]=np.where(cond,bb,out[...,2])
    out = np.clip((out+m[...,None])*255,0,255).astype(np.uint8)
    return np.dstack([out,a])

if __name__=='__main__':
    im=Image.open(sys.argv[1]).convert('RGBA')
    Image.fromarray(recolor_rgba(np.array(im))).save(sys.argv[2])
