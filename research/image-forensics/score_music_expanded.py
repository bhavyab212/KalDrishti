"""Run the local research checkpoints and a structured vision temperature sweep."""
import argparse
import base64
import gc
from io import BytesIO
import json
import math
import os
from pathlib import Path
import sys
import time
import urllib.request

from run_music_expanded import APP, OUT, ROOT, digest
from PIL import Image, ImageOps

RECORDS = json.loads((OUT / 'views.json').read_text(encoding='utf-8'))
NATIVE = [r for r in RECORDS if r['view'] == 'native']
STRESS = [r for r in RECORDS if r['view'] in {'native', 'mobile768', 'jpeg60'}]

def write(name, data):
    pending = OUT / f'{name}.tmp'
    pending.write_text(json.dumps(data, indent=2, allow_nan=False), encoding='utf-8')
    for attempt in range(12):
        try:
            pending.replace(OUT / f'{name}.json')
            return
        except PermissionError:
            if attempt==11:
                raise
            time.sleep(.1*(attempt+1))

def extras(face_only=False, fsd_only=False):
    import numpy as np
    import pandas
    import sklearn
    import torch
    import evaluate_custom_dataset as legacy
    from adapters import create_adapter
    from registry import ModelSpec, list_models, model_status
    from score_external_screening_spike import CACHE, MODELS, metaproof_pixels
    torch.set_num_threads(3)
    spec = {s.model_id: s for s in list_models()}
    device_list = ['cuda', 'cpu'] if torch.cuda.is_available() else ['cpu']
    artifact='face_crops' if face_only else 'fsd_native' if fsd_only else 'extras'
    result_path = OUT / f'{artifact}.json'
    result = json.loads(result_path.read_text(encoding='utf-8')) if result_path.exists() else {}

    def run(name, scope, records, load, devices=device_list):
        if result.get(name, {}).get('scores') and not result[name].get('errors'):
            return False
        attempts = []
        for device in devices:
            model = None
            try:
                start = time.monotonic()
                model, infer = load(device)
                scores, errors = {}, {}
                for r in records:
                    try:
                        value = infer(r['path'])
                        if value is not None and math.isfinite(value) and 0 <= value <= 1:
                            scores[r['sha256']] = float(value)
                        else:
                            errors[r['sha256']] = 'No eligible or finite result'
                    except Exception as error:
                        errors[r['sha256']] = f'{type(error).__name__}: {error}'[:360]
                result[name] = dict(scope=scope, device=device, scores=scores, errors=errors,
                                    wall_seconds=round(time.monotonic()-start,2), attempts=attempts)
                if scores:
                    break
                attempts.append({'device':device, 'reason':next(iter(errors.values()), 'No eligible result')})
            except Exception as error:
                attempts.append({'device':device, 'reason':f'{type(error).__name__}: {error}'[:420]})
                result[name] = dict(scope=scope, scores={}, attempts=attempts)
            finally:
                if hasattr(model, 'close'):
                    model.close()
                model = None
                infer = None
                gc.collect()
                torch.cuda.empty_cache()
        write(artifact, result)
        print(name, len(result[name]['scores']), result[name].get('attempts'), flush=True)
        return True

    def adapter(s, device):
        model = create_adapter(s, device)
        def predict(path):
            response = model.predict(path)
            return response.get('ai_score')
        return model, predict

    if fsd_only:
        from run_custom_dataset_benchmark import FSD_SRC, FSD_WEIGHTS, run_fsd_fast_score
        sys.path.insert(0,str(FSD_SRC))
        from fsd import FSDDetector
        device=device_list[0]
        model=FSDDetector.load(weights_dir=FSD_WEIGHTS,device=device,attribution=False)
        row=result.setdefault('fsd',dict(scope='whole',device=device,scores={},errors={},raw_z={},
                              note='Full FP64 checkpoint on original images. The FP32 trial was rejected because the raw statistic changed.'))
        for item in NATIVE:
            key=item['sha256']
            if key in row['scores']:
                continue
            start=time.monotonic()
            try:
                score,z,_=run_fsd_fast_score(model,Path(item['path']),device)
                row['scores'][key]=float(score)
                row['raw_z'][key]=float(z)
                row['errors'].pop(key,None)
            except Exception as error:
                row['errors'][key]=f'{type(error).__name__}: {error}'[:350]
            write(artifact,result)
            print(f"FSD original {len(row['scores'])}/{len(NATIVE)} · {time.monotonic()-start:.1f}s",flush=True)
        return

    if face_only:
        sys.path.insert(0,str(APP/'worker'))
        from analyze import face_proposals, read_image
        crops={}
        for r in STRESS:
            image,_=read_image(r['path'])
            found,_=face_proposals(image)
            files=[]
            for index,(x,y,w,h,confidence) in enumerate(found[:24]):
                if min(w,h)<32:
                    continue
                box=(max(0,round(x-w*.15)),max(0,round(y-h*.15)),
                     min(image.width,round(x+w*1.15)),min(image.height,round(y+h*1.15)))
                path=OUT/'yu_net_faces'/r['sha256']/f'face-{index}.png'
                path.parent.mkdir(parents=True,exist_ok=True)
                image.crop(box).save(path)
                files.append(path)
            crops[r['path']]=files
        for name in ('sbi_detector','efficientnet_ffpp','xception_ffpp','mesonet4'):
            def load(device,name=name):
                model=create_adapter(spec[name],device)
                def infer(path):
                    return max((float(model.predict(str(c))['ai_score']) for c in crops[path]),default=None)
                return model,infer
            run(name,'face', [r for r in STRESS if crops[r['path']]],load)
        return

    openfake = ModelSpec('openfake','OpenFake SwinV2','hf-image-classifier',
                        CACHE / 'openfake' / MODELS['openfake']['revision'], positive_label='fake')
    run('openfake','whole',RECORDS,lambda d: adapter(openfake,d))

    def meta(_device):
        import onnxruntime as ort
        options = ort.SessionOptions()
        options.intra_op_num_threads = 3
        weights = CACHE / 'metaproof' / MODELS['metaproof']['revision'] / 'detector.onnx'
        model = ort.InferenceSession(str(weights), options, providers=['CPUExecutionProvider'])
        return model, lambda path:float(model.run(['p_ai'], {'pixels':metaproof_pixels(path)})[0].reshape(-1)[0])
    run('metaproof','whole',RECORDS,meta,['cpu'])

    for name in ('image_aigi','smaug_ai_fast','sbi_detector','efficientnet_ffpp','xception_ffpp','mesonet4'):
        face = name in {'sbi_detector','efficientnet_ffpp','xception_ffpp','mesonet4'}
        run(name,'face' if face else 'whole',STRESS if face else RECORDS,lambda d:adapter(spec[name],d))
    valid, message = model_status(spec['image_aigi_swin'])
    result['image_aigi_swin'] = dict(scope='whole',scores={},attempts=[{'reason':message}])
    installed=spec['image_aigi_swin']
    weights=installed.model_dir/'model.safetensors'
    if not valid and weights.exists():
        candidate='image_aigi_swin (local unpinned checkpoint)'
        run(candidate,'whole',RECORDS,lambda d:adapter(installed,d))
        result[candidate]['checkpoint_sha256']=digest(weights)
        result[candidate]['note']='Local Safetensors only. The bytes do not match the registered manifest.'
    result['twind'] = dict(scope='face',scores={},attempts=[{'reason':'TwinD checkpoint and SCRFD checkpoint absent from the local model directory'}])

    for name in ('clip_vit_b32','clip_vit_l14','blip_itm_base','vilt_b32_itm'):
        def load_context(device, name=name):
            model = create_adapter(spec[name],device)
            def infer(path):
                camera = float(model.predict(path,caption='A photograph captured by a camera')['ai_score'])
                synthetic = float(model.predict(path,caption='An image generated by generative artificial intelligence')['ai_score'])
                return .5 + .5*(camera-synthetic)
            return model,infer
        run(name,'caption contrast',NATIVE,load_context)

    for name, scope in [('diffusionprint_trufor','local'),('iid_net','local'),
                        ('pscc_net','tamper'),('mantra_net','tamper')]:
        cap={'iid_net':480,'pscc_net':384,'mantra_net':384}.get(name)
        bounded={}
        if cap:
            for row in STRESS:
                with Image.open(row['path']) as opened:
                    image=ImageOps.exif_transpose(opened).convert('RGB')
                image.thumbnail((cap,cap),Image.Resampling.LANCZOS)
                if name=='pscc_net':
                    size=tuple(max(32,side//32*32) for side in image.size)
                    image=image.resize(size,Image.Resampling.BILINEAR)
                path=OUT/'bounded_inputs'/str(cap)/f"{row['sha256']}.png"
                path.parent.mkdir(parents=True,exist_ok=True)
                image.save(path)
                bounded[row['path']]=path
        def load(device, name=name):
            legacy.DEVICE = device
            model, _ = getattr(legacy, f'load_{name}')()
            return model, lambda path:legacy.run_localization_inference(name,model,bounded.get(path,Path(path)))
        print(f'{name}: starting {len(STRESS)} views at {"legacy limit" if not cap else str(cap)+" px"}', flush=True)
        started=run(name,scope,STRESS,load)
        if cap and started:
            result[name]['input_long_edge_cap']=cap
            write('extras',result)

    def fsd(device):
        from run_custom_dataset_benchmark import FSD_SRC, FSD_WEIGHTS, run_fsd_fast_score
        sys.path.insert(0,str(FSD_SRC))
        from fsd import FSDDetector
        model = FSDDetector.load(weights_dir=FSD_WEIGHTS, device=device, attribution=False)
        return model, lambda path:run_fsd_fast_score(model,Path(path),device)[0]
    run('fsd','whole',STRESS,fsd)
    write('extras',result)

def phase_b(name):
    import pandas as pd
    import torch
    import run_phase_b_benchmark as prior
    from shutil import copyfile
    torch.set_num_threads(3)
    if name == 'relayformer':
        vision_file=OUT/'vision.json'
        for _ in range(180):
            if not vision_file.exists() or len(json.loads(vision_file.read_text(encoding='utf-8')))>=224:
                break
            time.sleep(5)
        import timm
        create_model=timm.create_model
        # The complete checkpoint replaces the ViT. Avoid applying the
        # upstream pretrained-weight interpolation to the register tokens first.
        def create_local_model(*args,**options):
            options['pretrained']=False
            return create_model(*args,**options)
        timm.create_model=create_local_model
    scope, column, function = {
        'gapl':('whole','dest_filename',prior.run_gapl_inference),
        'maskclip':('local','image_id',prior.run_maskclip_inference),
        'relayformer':('tamper','filename',prior.run_relayformer_inference),
        'fsfm':('face','filename',prior.run_fsfm_inference),
    }[name]
    result_path = OUT / f'phase_{name}.json'
    if result_path.exists() and json.loads(result_path.read_text(encoding='utf-8')).get('scores'):
        return
    work = OUT / 'phase_b' / name
    folder = work / 'images'
    folder.mkdir(parents=True,exist_ok=True)
    if name == 'fsfm':
        import cv2
        proposals = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
    frame = []
    for r in RECORDS if scope == 'whole' else STRESS:
        filename = r['sha256']+Path(r['path']).suffix
        if name == 'fsfm':
            with Image.open(r['path']) as opened:
                image = ImageOps.exif_transpose(opened).convert('RGB')
            import numpy as np
            boxes = proposals.detectMultiScale(np.asarray(image.convert('L')),1.1,5,minSize=(40,40))
            if len(boxes) == 0:
                continue
            x,y,w,h = max(boxes,key=lambda box:box[2]*box[3])
            image.crop((max(0,x-w//6),max(0,y-h//6),min(image.width,x+w+w//6),min(image.height,y+h+h//6))).save(folder / filename)
        else:
            copyfile(r['path'],folder / filename)
        frame.append({column:filename,'sha256':r['sha256'],'has_mask':0,'mask_filename':None,
                      'label':0,'mask_path':None,'sample_id':r['sha256']})
    setattr(prior, {'gapl':'CASE_W_DIR','maskclip':'CASE_P_DIR','relayformer':'CASE_T_DIR','fsfm':'CASE_F_DIR'}[name],work)
    errors = []
    for device in (['cuda:0','cpu'] if torch.cuda.is_available() else ['cpu']):
        try:
            start = time.monotonic()
            data = function(pd.DataFrame(frame),work/device.replace(':','_'),torch.device(device))
            # The historical runners use zero timing for failed predictions.
            time_column = next(k for k in data if 'latency' in k)
            score_column = next(k for k in data if k.endswith('_score'))
            good = data[(data[time_column]>0) & data[score_column].between(0,1)]
            scores = {str(k):float(v) for k,v in zip(good.sha256,good[score_column])}
            write(f'phase_{name}',dict(scope=scope,scores=scores,device=device,attempts=errors,
                                       attempted=len(frame),wall_seconds=round(time.monotonic()-start,2)))
            if scores:
                print(name,len(scores),'of',len(frame),flush=True)
                return
            errors.append({'device':device,'reason':'All historical adapter calls failed'})
        except Exception as error:
            errors.append({'device':device,'reason':f'{type(error).__name__}: {error}'[:440]})
    write(f'phase_{name}',dict(scope=scope,scores={},attempts=errors))
    print(name,errors,flush=True)

def vision(variants=False):
    model = 'qwen3-vl:4b-instruct-q4_K_M'
    temperatures = (0,.1,.25,.5,.7,1,1.3,1.6,2)
    fields = {'assessment':{'type':'string','enum':['ai','real','uncertain']},
              'ai_score':{'type':'number','minimum':0,'maximum':1},
              'reason':{'type':'string'}}
    schema = {'type':'object','properties':fields,'required':list(fields),'additionalProperties':False}
    prompts = {
        'visual': 'Estimate whether the image is AI generated or a camera photograph from visible evidence. Consider lighting, geometry, and surface consistency. Report ai_score from 0 to 1 and an assessment. Use uncertain if evidence is weak. Give one short visible observation.',
        'skeptical': 'Review this image as a forensic triage reader. Ordinary photo editing, compression, artwork and synthetic content can look similar. Look for observable inconsistencies and plausible capture explanations. Output an ai_score from 0 to 1, assessment ai/real/uncertain, and one short reason.',
        'neutral_prior': 'Look for visual clues of image generation. Start at ai_score 0.5. Move away from 0.5 only for a discriminating visual cue. Plausible lighting and realistic appearance alone do not rule out AI generation. Use uncertain for scores from 0.35 through 0.65. Give one short observation.',
        'region_review': 'Inspect the image foreground, small objects, edges, hands or faces if present, and background consistency. Assess whether visible anomalies favor fully generated content. Give a short specific observation, a 0 to 1 AI score, and an ai, real, or uncertain assessment.',
    }
    artifact='vision_variants' if variants else 'vision'
    target = OUT / f'{artifact}.json'
    results = json.loads(target.read_text(encoding='utf-8')) if target.exists() else []
    done = {(r['sha256'],r['prompt'],r['temperature'],r['seed']) for r in results if 'answer' in r}
    factors=([('neutral_prior',0,42,768),('neutral_prior',.7,42,768),('region_review',0,42,1024)] if variants else
             [('visual',t,42,480) for t in temperatures] + [('skeptical',t,42,480) for t in (0,.7,1.3)] +
             [('visual',.7,7,480),('visual',1.3,7,480)])
    for style, temperature, seed, maximum_side in factors:
        for r in NATIVE:
            key = (r['sha256'],style,temperature,seed)
            if key in done:
                continue
            with Image.open(r['path']) as opened:
                image = ImageOps.exif_transpose(opened).convert('RGB')
            image.thumbnail((maximum_side,maximum_side),Image.Resampling.LANCZOS)
            with BytesIO() as buf:
                image.save(buf,format='JPEG',quality=92)
                encoded = base64.b64encode(buf.getvalue()).decode('ascii')
            payload = dict(model=model,stream=False,think=False,format=schema,keep_alive='2m',
                           messages=[dict(role='user',content=prompts[style],images=[encoded])],
                           options=dict(temperature=temperature,seed=seed,num_predict=120,num_ctx=2048))
            row = dict(sha256=r['sha256'],prompt=style,temperature=temperature,seed=seed,maximum_side=maximum_side)
            request = urllib.request.Request('http://127.0.0.1:11434/api/chat',
                            data=json.dumps(payload).encode(),headers={'Content-Type':'application/json'})
            try:
                with urllib.request.urlopen(request,timeout=50) as reply:
                    output=json.load(reply)
                answer=json.loads(output['message']['content'])
                if answer['assessment'] not in ('ai','real','uncertain') or not 0<=float(answer['ai_score'])<=1:
                    raise ValueError('Invalid assessment or score')
                row.update(answer=answer,elapsed_ns=output.get('total_duration'))
            except Exception as error:
                row['error']=f'{type(error).__name__}: {error}'[:260]
            results = [old for old in results if (old['sha256'],old['prompt'],old['temperature'],old['seed'])!=key]
            results.append(row)
            write(artifact,results)
        print(style,temperature,seed,sum('answer' in r for r in results),flush=True)

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage',choices=('extras','face_crops','fsd_native','gapl','maskclip','relayformer','fsfm','vision','vision_variants'))
    stage=parser.parse_args().stage
    if stage=='extras': extras()
    elif stage=='face_crops': extras(face_only=True)
    elif stage=='fsd_native': extras(fsd_only=True)
    elif stage in {'vision','vision_variants'}: vision(variants=stage=='vision_variants')
    else: phase_b(stage)
