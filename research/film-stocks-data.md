# Film stock data: Vision3 5219/5207/5203, print 2383 (for 25)

Source of the numbers: spektrafilm (Andrea Volpato) stock profiles, "created by processing raw measurement data from data-sheets". Licence **CC BY-SA 4.0**: credit "spektrafilm profile by Andrea Volpato" in luts/CREDITS.md or the code if these numbers ship. Files: `src/spektrafilm/data/profiles/{kodak_vision3_500t,kodak_vision3_250d,kodak_vision3_50d,kodak_2383}.json` in https://github.com/andreavolpato/agx-emulsion . Values below were read out of those files with a script, not off the PDF graphs by eye.

Fuji Eterna 500T / 250D / Vivid: **no profile in that repo, and no numbers here.** Fuji discontinued them; fit them by eye, or use the Fuji LUTs in luts/ as a reference.

Kodak datasheet PDF (confirmed URL): 5219 https://www.kodak.com/content/pdfs/motion/KODAK-VISION3-500T-5219-7219-technical-information.pdf . The others are on kodak.com under the same series: search "H-1-5207", "H-1-5203", "H-1-2383".

## Conventions
- Density = **density above base (Dmin)**; the profiles store curves with Dmin removed. Negatives: Status M. 2383: Status A.
- log H axis = the profile's relative log10 exposure. **Assumed** (not verified in their code): 0 is the datasheet's normal/reference exposure (18% grey). Consistent with that, every negative sits at D≈0.7 above base at log H 0, mid-straight-line.
- Reference illuminant: 500T tungsten (3200 K), 250D/50D D55, 2383 printer light.

## 1. Characteristic curves (density above Dmin, R / G / B)

| log H | 5219 500T | 5207 250D | 5203 50D | 2383 print |
|---|---|---|---|---|
| -3.00 | 0.000 0.000 0.000 | 0.000 0.000 0.000 | 0.000 0.000 0.000 | 0.000 0.000 0.000 |
| -2.51 | 0.004 0.005 0.004 | 0.002 0.004 0.004 | 0.000 0.000 0.001 | 0.000 0.000 0.000 |
| -2.01 | 0.025 0.030 0.024 | 0.018 0.026 0.026 | 0.006 0.008 0.008 | 0.000 0.001 0.000 |
| -1.52 | 0.103 0.111 0.104 | 0.080 0.103 0.112 | 0.058 0.065 0.076 | 0.000 0.000 0.000 |
| -1.02 | 0.273 0.271 0.285 | 0.230 0.268 0.301 | 0.236 0.246 0.284 | 0.001 0.000 0.001 |
| -0.50 | 0.515 0.489 0.552 | 0.463 0.505 0.570 | 0.497 0.502 0.567 | 0.065 0.058 0.057 |
| -0.01 | 0.750 0.684 0.810 | 0.696 0.720 0.827 | 0.720 0.714 0.811 | 0.654 0.555 0.468 |
| 0.49 | 0.973 0.880 1.062 | 0.913 0.934 1.078 | 0.940 0.945 1.082 | 2.543 1.931 1.876 |
| 0.98 | 1.207 1.095 1.314 | 1.140 1.169 1.330 | 1.168 1.187 1.357 | 3.631 3.038 2.864 |
| 1.47 | 1.424 1.301 1.554 | 1.356 1.397 1.564 | 1.380 1.411 1.612 | 3.796 3.280 3.016 |
| 2.00 | 1.590 1.469 1.742 | 1.527 1.585 1.745 | 1.536 1.588 1.804 | 3.801 3.293 3.023 |
| 2.49 | 1.683 1.566 1.849 | 1.626 1.696 1.844 | 1.604 1.669 1.887 | 3.801 3.293 3.023 |
| 2.98 | 1.725 1.614 1.898 | 1.673 1.749 1.888 | 1.621 1.691 1.908 | 3.801 3.293 3.023 |
| 4.00 | 1.745 1.639 1.921 | 1.695 1.777 1.907 | 1.624 1.695 1.911 | 3.801 3.294 3.023 |

The 2383 log H axis is the print's own exposure (light through the negative), not scene exposure. Its curve goes from toe to Dmax within about 1.5 log H, so sample it finely: the full 256-point tables are in the JSON (`data.log_exposure`, `data.density_curves`).

## 2. Dmax (above base) and gamma

| Stock | Dmax R / G / B (above base) | Gamma, straight line R / G / B | Fit range |
|---|---|---|---|
| 5219 500T | 1.75 / 1.64 / 1.92 | 0.47 / 0.41 / 0.51 | D 0.3-1.2 |
| 5207 250D | 1.70 / 1.78 / 1.91 | 0.46 / 0.45 / 0.51 | D 0.3-1.2 |
| 5203 50D | 1.62 / 1.70 / 1.91 | 0.46 / 0.47 / 0.53 | D 0.3-1.2 |
| 2383 print | 3.80 / 3.29 / 3.02 | 3.47 / 2.74 / 2.93 | D 0.5-2.0 |

- Gamma = average slope between the two densities in "Fit range". The peak slope over 0.3 log H is a little higher: 500T 0.48/0.45/0.54, 2383 4.2/3.2/3.4.
- System gamma (neg × print) ≈ 0.47 × 2.9 ≈ 1.4.
- Dmin (base + fog, with the orange mask) is not stored in these profiles (`base_density` is null). Read it off the PDF curves; **estimate** for Vision3 Status M: R ≈0.2, G ≈0.6, B ≈0.8. 2383 Dmin Status A ≈0.05-0.06 per channel (**estimate**).
- Dmax here is the top of the measured range: for the negatives it's the end of the data, not true saturation.

## 3. Spectral sensitivity (peak, band within -0.3 log of peak = half sensitivity)

| Stock | Red layer | Green layer | Blue layer |
|---|---|---|---|
| 5219 500T | 655 nm (605-665) | 550 nm (525-575) | 405 nm (385-475), broad |
| 5207 250D | 655 nm (615-665) | 550 nm (525-575) | 470 nm (395-475) |
| 5203 50D | 650 nm (610-660) | 550 nm (530-570) | 470 nm (405-475) |
| 2383 print | 695 nm | 550 nm | 465 nm |

5 nm sampling. The 500T blue layer is nearly flat from 385 to 475 nm (its peak falls at the short end). 2383's red layer also has a UV tail at 380 nm in the data, so its peak is taken over 580-760 nm.

## 4. Print-through / LAD
Not in the profiles; **not verified here**. The aims in your message (Status A ≈ 1.09 / 1.06 / 1.03 for the LAD patch on 2383) match common lab practice, but I couldn't confirm them in a Kodak source this pass. The 2383 datasheet (H-1-2383) and Kodak's LAD documentation are where to check.
**Estimate:** to land mid-grey near 1.0 print density, aim the printer offset so the negative's mid-grey reaches 2383's steep middle, around print log H 0.1-0.2 on this axis (D≈0.9-1.4 above base). Set this offset by solving for the neutral grey, as spektrafilm's enlarger balance does, rather than taking it from this note.

## How to fit (suggestion)
Fit per channel D(logH) = Dmax / (1 + exp(-k (logH - x0))) to the negative table, or use spektrafilm's own model: a sum of 3 normal CDFs per channel (centres, amplitudes and sigmas are in `data.density_curves_model`). The 3-CDF model fits the whole curve, including the long Vision3 shoulder; a single sigmoid will miss the shoulder.
