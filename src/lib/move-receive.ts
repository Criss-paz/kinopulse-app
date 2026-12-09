// Imported first in main.tsx: the data a move brings must be in place before any module reads it
// (the catalog decides at import time whether a kids profile is in use).
import { receiveMove } from './move'

receiveMove()
