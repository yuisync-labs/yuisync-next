import {afterEach,expect,it,vi} from 'vitest'
import {createAgendaDragGeometry,chooseAgendaSlot,agendaScrollStep} from './agendaDragGeometry'
import {chooseAgendaSlot as fullScan} from './agendaOperationalCore'

const rect=(left,top,w,h)=>({left,top,width:w,height:h,right:left+w,bottom:top+h})
afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks()})

it('preserves exact hits and native ties in visible slots through scroll, zoom, lunch, and removed/disabled columns',()=>{
  let cases=0
  for(const staff of [3,6]) for(const zoom of [0.8,1,1.25,1.75]) {
    let sx=-35.25,sy=70.5
    const outer=document.createElement('div'),grid=document.createElement('div')
    outer.style.overflow='hidden'
    outer.getBoundingClientRect=()=>rect(20,50,850,460)
    grid.className='yuisync-agenda-daily-grid'
    grid.getBoundingClientRect=()=>rect(sx,sy,staff*140*zoom,1400*zoom)
    outer.append(grid);document.body.replaceChildren(outer)
    const buttons=[]
    for(let c=0;c<staff;c++)for(let r=0;r<60;r++){
      const slot=document.createElement('button')
      slot.setAttribute('aria-label','Agendar as '+c+':'+r)
      const hidden=r>=18&&r<24
      if(hidden)slot.style.display='none'
      slot.disabled = c===staff-1
      slot.getBoundingClientRect=()=>hidden&&slot.style.display==='none' ? rect(0,0,0,0) :
        rect(sx+c*140*zoom,sy+(r>=24?r-6:r)*23*zoom,140*zoom,23*zoom)
      buttons.push(slot);grid.append(slot)
    }
    const source=createAgendaDragGeometry(outer,()=>{})
    for(const [dx,dy] of [[0,0],[-62,-180],[0,-325]]) {
      sx+=dx;sy+=dy;outer.dispatchEvent(new Event('scroll'))
      const snap=source.snapshot(),clip=snap.clip
      const actualVisible=buttons.filter(b=>{
        const r=b.getBoundingClientRect()
        return !b.disabled && r.width>0 && r.height>0 && r.bottom>clip.top && r.top<clip.bottom &&
          r.right>clip.left && r.left<clip.right
      })
      for(const y of [51,76,92,158,201,244,305,377,451,499,sy+23*zoom,sy+46*zoom])
        for(const x of [21,75,130,181,243,320,412,525,618,735,808,855,sx+140*zoom]) {
          const inBounds=x>=clip.left&&x<=clip.right&&y>=clip.top&&y<=clip.bottom
          const expected=inBounds?fullScan(actualVisible,x,y):null
          expect(chooseAgendaSlot(snap,x,y)).toBe(expected);cases++
        }
    }
    for(const b of buttons.slice(0,60))b.disabled=true
    expect(source.snapshot().rows.find(r=>buttons.slice(0,60).includes(r.slot))).toBeUndefined()
    expect(chooseAgendaSlot(source.snapshot(),-1,0)).toBeNull()
    source.dispose()
  }
  expect(cases).toBe(3744)
})

it('never requests scrolling at a real limit; clamps the last movement and pauses outside',()=>{
  expect(agendaScrollStep(1,0,500,0,700)).toBe(0)
  expect(agendaScrollStep(499,0,500,700,700)).toBe(0)
  expect(agendaScrollStep(499,0,500,697,700)).toBe(3)
  expect(agendaScrollStep(1,0,500,2,700)).toBe(-2)
  expect(agendaScrollStep(250,0,500,300,700)).toBe(0)
  expect(agendaScrollStep(520,0,500,300,700)).toBe(0)
})
