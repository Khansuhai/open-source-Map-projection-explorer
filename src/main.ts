/**
 * 3D → 2D Dish — Application entry point
 */
import './styles/main.css';
import { applyTheme, getTheme } from './styles/theme';
import { initShelf } from './shelf/shelf-ui';

applyTheme(getTheme());

const app = document.getElementById('app');
if (app) {
  initShelf(app);
}
