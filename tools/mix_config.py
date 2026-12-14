"""解析构建器的配乐计划和旧版 cues.json，混音阶段只消费规范字段。"""


def _parse_resolved_bgm_plan(plan):
    mode = plan.get('mode') or 'none'
    def_vol = 0.0 if mode == 'none' else (0.18 if mode == 'file' else 0.16)
    return {
        'mode': mode,
        'src': plan.get('src') if mode == 'file' else None,
        'volume': float(plan.get('volume', def_vol)),
        'duck': float(plan.get('duck', 0.55)),
        'loop': bool(plan.get('loop', True)),
    }


def parse_bgm_cfg(raw_bgm):
    if raw_bgm in (False, None, 'none'):
        return {'mode': 'none', 'volume': 0.0, 'duck': 0.55, 'loop': True}
    if isinstance(raw_bgm, str):
        mode = raw_bgm if raw_bgm in ('ambient', 'chiptune') else 'file'
        return {'mode': mode, 'src': raw_bgm, 'volume': 0.16 if mode != 'file' else 0.18, 'duck': 0.55, 'loop': True}
    if isinstance(raw_bgm, dict):
        if 'mode' in raw_bgm:
            return _parse_resolved_bgm_plan(raw_bgm)
        if raw_bgm.get('bake') is False:
            return {'mode': 'none', 'volume': 0.0, 'duck': 0.0, 'loop': True}
        if raw_bgm.get('src'):
            return {'mode': 'file', 'src': raw_bgm['src'], 'volume': float(raw_bgm.get('volume', 0.18)), 'duck': float(raw_bgm.get('duck', 0.55)), 'loop': bool(raw_bgm.get('loop', True))}
        preset = raw_bgm.get('preset', 'ambient')
        if preset in (False, 'none'):
            return {'mode': 'none', 'volume': 0.0, 'duck': 0.55, 'loop': True}
        return {'mode': preset, 'volume': float(raw_bgm.get('volume', 0.16)), 'duck': float(raw_bgm.get('duck', 0.55)), 'loop': True}
    return {'mode': 'ambient', 'volume': 0.16, 'duck': 0.55, 'loop': True}


def parse_sfx_cfg(raw_sfx):
    if raw_sfx in (False, None, 'none'):
        return {'preset': 'none', 'volume': 0.0, 'transition': None, 'impact': None, 'events': []}
    if isinstance(raw_sfx, str):
        return {'preset': raw_sfx, 'volume': 0.28 if raw_sfx == 'chiptune' else 0.18, 'transition': None, 'impact': None, 'events': []}
    if isinstance(raw_sfx, dict):
        preset = raw_sfx.get('preset', 'soft')
        def_vol = 0.0 if preset in (False, 'none') else (0.28 if preset == 'chiptune' else 0.18)
        return {'preset': 'none' if preset is False else preset, 'volume': float(raw_sfx.get('volume', def_vol)), 'transition': raw_sfx.get('transition'), 'impact': raw_sfx.get('impact'), 'events': raw_sfx.get('events', [])}
    return {'preset': 'soft', 'volume': 0.18, 'transition': None, 'impact': None, 'events': []}
