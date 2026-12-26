import { it } from 'vitest'
import { assetControls, directoryControls, scannerControls } from './scanner-controls'

it('flags synthetic credentials by category without echoing the matched value', scannerControls)
it('requires all asset types and redacts nested findings', assetControls)
it('rejects dotfiles, key files and nested findings when scanning a directory', directoryControls)
