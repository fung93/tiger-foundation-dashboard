// The retired alternate hostname must not serve the primary site's assets.
import {closedResponse} from './privacy.mjs';
export default {fetch:closedResponse};
