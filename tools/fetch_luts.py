#!/usr/bin/env python3
"""Downloads the bundled LUT library into luts/<category>/ and writes luts/index.json.

Sources (licences in luts/CREDITS.md):
  EditorHub originals, movie looks, community picks: https://editor-hub.com/assets/luts  (CC0)
  Film-Luts (G'MIC film emulations):                 https://github.com/YahiaAngelo/Film-Luts  (MIT)
Run: python3 -I tools/fetch_luts.py   (skips files already downloaded)
"""
import json, os, sys, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'luts')
EH = 'https://editor-hub.com/luts/{}.cube'
FL = 'https://raw.githubusercontent.com/YahiaAngelo/Film-Luts/main/luts/{}.cube'

CATS = [  # id, label, [(source, slug, name or None)]
  ('warm', 'Teplé', [
    ('eh', 'eh-golden-hour', 'Golden Hour'), ('eh', 'eh-movie-amber-haze', 'Amber Haze'),
    ('eh', 'eh-movie-arrakis', 'Arrakis'), ('eh', 'eh-movie-dust-bowl', 'Dust Bowl'),
    ('eh', 'eh-movie-wasteland', 'Wasteland'), ('eh', 'eh-movie-coral-soft', 'Coral Soft'),
    ('eh', 'eh-movie-montmartre', 'Montmartre'), ('eh', 'fresh-vintage-warmth', 'Vintage Warmth'),
    ('eh', 'eh-movie-midsummer', 'Midsummer'), ('fl', 'instant_consumer/polaroid_px-680_warm', None),
    ('fl', 'instant_consumer/polaroid_px-70_warm', None), ('fl', 'negative_new/kodak_portra_400_+', 'Kodak Portra 400 +')]),
  ('blue', 'Modré a chladné', [
    ('eh', 'eh-deep-teal', 'Deep Teal'), ('eh', 'eh-midnight', 'Midnight'),
    ('eh', 'eh-movie-miami-blue', 'Miami Blue'), ('eh', 'eh-movie-frontier-cold', 'Frontier Cold'),
    ('eh', 'eh-movie-night-drive', 'Night Drive'), ('eh', 'fresh-teal-rec709', 'Teal Rec709'),
    ('eh', 'fresh-blue-pink', 'Blue & Pink'), ('eh', 'fresh-cinestill-800', 'CineStill 800T'),
    ('fl', 'instant_consumer/polaroid_px-680_cold', None), ('fl', 'instant_consumer/polaroid_px-70_cold', None),
    ('fl', 'instant_pro/fuji_fp-100c_cool', None), ('fl', 'instant_consumer/polaroid_time_zero_expired_cold', None)]),
  ('dramatic', 'Dramatické', [
    ('eh', 'eh-blockbuster', 'Blockbuster'), ('eh', 'eh-movie-bleach-bypass', 'Bleach Bypass'),
    ('eh', 'eh-movie-stairway', 'Stairway'), ('eh', 'eh-movie-red-accent', 'Red Accent'),
    ('eh', 'eh-movie-dons-office', "Don's Office"), ('eh', 'eh-movie-rain-city', 'Rain City'),
    ('eh', 'eh-moody-forest', 'Moody Forest'), ('eh', 'eh-neon-punch', 'Neon Punch'),
    ('eh', 'eh-movie-crimson-hallway', 'Crimson Hallway'), ('eh', 'fresh-peaky-blinders', 'Peaky Blinders'),
    ('eh', 'fresh-the-woods', 'The Woods'), ('eh', 'eh-movie-code-green', 'Code Green'),
    ('eh', 'fresh-celluloid', 'Celluloïd'), ('eh', 'fresh-severn', 'Severn')]),
  ('vintage', 'Old film a vintage', [
    ('fl', 'colorslide/kodak_kodachrome_25', None), ('fl', 'colorslide/kodak_kodachrome_64', None),
    ('fl', 'colorslide/kodak_kodachrome_200', None), ('fl', 'colorslide/polaroid_669', None),
    ('fl', 'colorslide/polaroid_690', None), ('fl', 'colorslide/polaroid_polachrome', None),
    ('fl', 'instant_consumer/polaroid_time_zero_expired', None), ('fl', 'colorslide/agfa_precisa_100', None),
    ('fl', 'colorslide/lomography_x-pro_slide_200', None), ('fl', 'negative_color/lomography_redscale_100', None),
    ('fl', 'fujixtransiii/fuji_xtrans_iii_sepia', 'Sepia'), ('eh', 'eh-matte-fade', 'Matte Fade'),
    ('fl', 'colorslide/kodak_ektachrome_100_vs', None), ('eh', 'eh-movie-pastel-hotel', 'Pastel Hotel')]),
  ('negative', 'Filmový negativ', [
    ('fl', 'negative_new/kodak_portra_160', None), ('fl', 'negative_new/kodak_portra_400', None),
    ('fl', 'negative_new/kodak_portra_800', None), ('fl', 'negative_new/fuji_400h', None),
    ('fl', 'negative_new/fuji_160c', None), ('fl', 'negative_new/fuji_800z', None),
    ('fl', 'negative_color/kodak_ektar_100', None), ('fl', 'negative_color/fuji_superia_200', None),
    ('fl', 'negative_color/agfa_vista_200', None), ('fl', 'negative_color/fuji_superia_hg_1600', None),
    ('fl', 'negative_color/fuji_superia_reala_100', None), ('fl', 'negative_color/agfa_ultra_color_100', None),
    ('fl', 'negative_old/kodak_portra_400_uc', None)]),
  ('slide', 'Diapozitiv', [
    ('fl', 'colorslide/fuji_velvia_50', None), ('fl', 'colorslide/fuji_velvia_100_generic', None),
    ('fl', 'colorslide/fuji_provia_100f', None), ('fl', 'colorslide/fuji_provia_400x', None),
    ('fl', 'colorslide/fuji_astia_100f', None), ('fl', 'colorslide/fuji_sensia_100', None),
    ('fl', 'colorslide/kodak_e-100_gx_ektachrome_100', None), ('fl', 'colorslide/kodak_elite_chrome_200', None),
    ('fl', 'colorslide/kodak_elite_chrome_400', None), ('fl', 'colorslide/kodak_elite_extracolor_100', None),
    ('fl', 'colorslide/fuji_fp_100c', None)]),
  ('bw', 'Černobílé', [
    ('fl', 'bw/kodak_tri-x_400', None), ('fl', 'bw/ilford_hp_5_plus_400', None),
    ('fl', 'bw/ilford_delta_3200', None), ('fl', 'bw/fuji_neopan_acros_100', None),
    ('fl', 'bw/kodak_t-max_100', None), ('fl', 'bw/kodak_t-max_3200', None),
    ('fl', 'bw/rollei_retro_80s', None), ('fl', 'bw/ilford_pan_f_plus_50', None),
    ('fl', 'bw/agfa_apx_100', None), ('fl', 'bw/ilford_xp_2', None),
    ('fl', 'bw/polaroid_667', None), ('fl', 'bw/kodak_hie_hs_infra', 'Kodak HIE Infrared'),
    ('fl', 'bw/rollei_ortho_25', None)]),
  ('print', 'Kino print', [
    ('fl', 'print/kodak_2383_constlmap', 'Kodak 2383'), ('fl', 'print/kodak_2383_constlclip', 'Kodak 2383 clip'),
    ('fl', 'print/kodak_2383_cuspclip', 'Kodak 2383 cusp'), ('fl', 'print/kodak_2393_constlmap', 'Kodak 2393'),
    ('fl', 'print/kodak_2393_constlclip', 'Kodak 2393 clip'), ('fl', 'print/kodak_2393_cuspclip', 'Kodak 2393 cusp'),
    ('fl', 'print/fuji_3513_constlmap', 'Fuji 3513'), ('fl', 'print/fuji_3513_constlclip', 'Fuji 3513 clip'),
    ('fl', 'print/fuji_3513_cuspclip', 'Fuji 3513 cusp'), ('fl', 'print/fuji_3510_constlmap', 'Fuji 3510'),
    ('fl', 'print/fuji_3510_constlclip', 'Fuji 3510 clip'), ('fl', 'print/fuji_3510_cuspclip', 'Fuji 3510 cusp')]),
  ('fuji', 'Fuji simulace', [
    ('fl', 'fujixtransiii/fuji_xtrans_iii_classic_chrome', 'Classic Chrome'), ('fl', 'fujixtransiii/fuji_xtrans_iii_pro_neg_hi', 'Pro Neg Hi'),
    ('fl', 'fujixtransiii/fuji_xtrans_iii_pro_neg_std', 'Pro Neg Std'), ('fl', 'fujixtransiii/fuji_xtrans_iii_provia', 'Provia'),
    ('fl', 'fujixtransiii/fuji_xtrans_iii_velvia', 'Velvia'), ('fl', 'fujixtransiii/fuji_xtrans_iii_astia', 'Astia'),
    ('fl', 'fujixtransiii/fuji_xtrans_iii_acros', 'Acros'), ('fl', 'fujixtransiii/fuji_xtrans_iii_acros+r', 'Acros + R'),
    ('fl', 'fujixtransiii/fuji_xtrans_iii_acros+ye', 'Acros + Ye'), ('fl', 'fujixtransiii/fuji_xtrans_iii_mono', 'Monochrome')]),
]

SRC = {'eh': ('EditorHub', 'CC0 1.0'), 'fl': ("Film-Luts (G'MIC)", 'MIT')}
UPPER = {'px-680', 'px-70', 'hp', 'xp', 'apx', 'nc', 'vc', 'uc', 'gx', 'fp', 'hg', 'e-100', 'x-pro', 'hie', 'hs'}


def nice(slug):
    words = slug.split('/')[-1].replace('_', ' ').split()
    return ' '.join(w.upper() if w in UPPER else w.capitalize() for w in words)


def check(text):
    """Returns N if text is a valid 3D .cube with N^3 rows, else raises."""
    n, rows = 0, 0
    for line in text.splitlines():
        t = line.split()
        if not t or t[0].startswith('#'): continue
        if t[0] == 'LUT_3D_SIZE': n = int(t[1])
        elif t[0][0] in '-.0123456789' and len(t) == 3: rows += 1
    if n < 2 or rows != n ** 3: raise ValueError(f'bad cube: size {n}, rows {rows}')
    return n


def main():
    index = []
    for cid, label, items in CATS:
        os.makedirs(os.path.join(ROOT, cid), exist_ok=True)
        entries = []
        for src, slug, name in items:
            fname = slug.split('/')[-1].replace('+', 'plus') + '.cube'
            path = os.path.join(ROOT, cid, fname)
            if not os.path.exists(path):
                url = (EH if src == 'eh' else FL).format(urllib.request.quote(slug))
                req = urllib.request.Request(url, headers={'User-Agent': 'lut-fetch'})
                text = urllib.request.urlopen(req, timeout=60).read().decode('utf-8', 'replace')
                check(text)
                with open(path, 'w') as f: f.write(text)
            n = check(open(path).read())
            entries.append({'name': name or nice(slug), 'file': f'{cid}/{fname}', 'size': n,
                            'source': SRC[src][0], 'license': SRC[src][1]})
            print(f'{cid:9} {n:3} {fname}')
        index.append({'id': cid, 'label': label, 'luts': entries})
    with open(os.path.join(ROOT, 'index.json'), 'w') as f: json.dump(index, f, ensure_ascii=False, indent=1)
    print('total', sum(len(c['luts']) for c in index))


if __name__ == '__main__':
    sys.exit(main())
